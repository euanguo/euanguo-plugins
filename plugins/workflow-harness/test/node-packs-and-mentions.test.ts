import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import type { BbPluginApi, PluginMentionProviderRegistration } from "@get-bb/plugin-sdk";
import { WORKFLOW_ACTIONS } from "../lib/contracts.ts";
import { DEFAULT_GLOBAL_POLICY } from "../lib/policy.ts";
import {
  assertNodePackAtomicSkills,
  CLASS_B_SKILL_IN_NODE_PACK,
  compileLiftedNodeToGraph,
  compileNodePackToGraph,
  encodeWorkflowMentionId,
  liftedNodeGraphId,
  mentionExecutionMode,
  parseWorkflowMentionId,
  WorkflowNodePackSchema,
  WorkflowNodePackSchema as NodePackSchema,
  type WorkflowNodePack,
} from "../lib/node-pack.ts";
import { validateGraphAgainstPolicy } from "../lib/policy.ts";
import { deleteRepoPreset, readRepoPresets, writeRepoPreset } from "../host/presets/repo-presets.ts";
import { createNodePackStore } from "../server/node-pack-store.ts";
import { createPresetStore } from "../server/preset-store.ts";
import { createWorkflowMentionProvider } from "../server/mention-provider.ts";
import { cliCallerContext, executeAction, WorkflowActionError } from "../server/action-router.ts";
import { createWorkflowServerRuntime } from "../server.ts";
import {
  createFakeHost, createFakeSkills, createFakeThreads, createHashPort, createVirtualClock,
} from "./support/kernel-fakes.ts";
import type { SkillResolutionRequest, WorkflowSkillPort } from "../kernel/ports.ts";

/**
 * Single-node skill packs and the mention wire format.
 *
 * Three walls are proved here: the store keeps one physical truth per scope, a
 * leaf pack can never mount an orchestrator skill, and a one-node run still goes
 * through the project's static policy proof before it exists.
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

const repoHost = {
  readRepoPresets: async (input: { repoPath: string; subdir?: "workflows" | "node-packs" }) => readRepoPresets(input),
  writeRepoPreset: async (input: { repoPath: string; id: string; json: string; subdir?: "workflows" | "node-packs" }) => writeRepoPreset(input),
  deleteRepoPreset: async (input: { repoPath: string; id: string; subdir?: "workflows" | "node-packs" }) => deleteRepoPreset(input),
};

type AgentNode = Extract<WorkflowNodePack["node"], { kind: "agent" }>;

function agentNode(): AgentNode {
  const node = pack().node;
  if (node.kind !== "agent") throw new Error("fixture must be an agent node");
  return node;
}

function pack(overrides: Record<string, unknown> = {}): WorkflowNodePack {
  return NodePackSchema.parse({
    schemaVersion: 1,
    id: "research-probe",
    title: "调研探针",
    description: "只读调研",
    executionMode: "inline",
    node: {
      kind: "agent", id: "probe", label: "调研探针", profile: "researcher",
      skills: ["research"], workspaceMode: "repo_tree_readonly",
      inputs: [{ as: "task", source: { kind: "run_input" } }],
      instructions: "只读调研并给出带证据的结论。",
    },
    ...overrides,
  });
}

/* ------------------------------------------------------------------ schema --- */

describe("single-node pack schema", () => {
  it("parses every builtin pack and compiles it to one legal graph", () => {
    for (const id of ["research", "code-review", "parallel-research", "poteto-architect", "poteto-simplify"]) {
      const raw: unknown = JSON.parse(readFileSync(new URL(`../node-packs/${id}.json`, import.meta.url), "utf8"));
      const parsed = WorkflowNodePackSchema.parse(raw);
      assert.equal(parsed.id, id);
      assert.ok(parsed.description && parsed.description.trim().length > 0, `${id} pack description`);
      assert.ok(parsed.node.description && parsed.node.description.trim().length > 0, `${id} node description`);
      const graph = compileNodePackToGraph(parsed);
      assert.equal(graph.schemaVersion, 1);
      assert.equal(graph.id, parsed.id);
      assert.equal(graph.entryNodeId, parsed.node.id);
      assert.equal(graph.nodes.length, 1);
      assert.deepEqual(graph.edges, []);
      const proof = validateGraphAgainstPolicy(graph, DEFAULT_GLOBAL_POLICY);
      assert.equal(proof.ok, true, `${id}: ${proof.violations.map((v) => v.code).join(",")}`);
    }
    const parallel: unknown = JSON.parse(readFileSync(new URL("../node-packs/parallel-research.json", import.meta.url), "utf8"));
    assert.equal(WorkflowNodePackSchema.parse(parallel).executionMode, "harness_run");
  });

  it("defaults the execution mode and rejects unknown fields", () => {
    const { executionMode: _dropped, ...withoutMode } = pack();
    assert.equal(NodePackSchema.parse(withoutMode).executionMode, "inline");
    assert.equal(NodePackSchema.safeParse({ ...pack(), extra: true }).success, false);
    assert.equal(NodePackSchema.safeParse({ ...pack(), executionMode: "remote" }).success, false);
    assert.equal(NodePackSchema.safeParse({ ...pack(), node: { kind: "router" } }).success, false);
  });

  it("refuses every orchestrator skill on a leaf pack", () => {
    for (const skill of ["interrogate", "arena", "swarm", "poteto-mode", "figure-it-out", "plugin:arena", "poteto_mode"]) {
      assert.throws(
        () => assertNodePackAtomicSkills({ ...agentNode(), skills: ["research", skill] }),
        new RegExp(CLASS_B_SKILL_IN_NODE_PACK, "u"),
        skill,
      );
    }
    assert.doesNotThrow(() => assertNodePackAtomicSkills(pack().node));
  });

  it("lifts a preset node into a bounded one-node graph", () => {
    const id = liftedNodeGraphId("a-very-long-preset-id".repeat(4), "a-very-long-node-id".repeat(3));
    assert.match(id, /^[a-z0-9][a-z0-9._-]{0,79}$/u);
    assert.ok(id.length <= 80);
    const graph = compileLiftedNodeToGraph({ id: "tdd-bugfix", title: "TDD" }, pack().node);
    assert.equal(graph.title, `TDD · ${pack().node.label}`);
    assert.equal(graph.nodes.length, 1);
  });

  it("drops sibling-node inputs and refuses a node that needs a whole graph", () => {
    const source = pack().node;
    if (source.kind !== "agent") throw new Error("fixture must be an agent");
    const graph = compileLiftedNodeToGraph({ id: "research-rfc", title: "RFC" }, {
      ...source,
      inputs: [
        { as: "task", source: { kind: "run_input" } },
        { as: "research", source: { kind: "node_output", nodeId: "research_tracks" } },
        { as: "diff", source: { kind: "git_diff", base: { kind: "node_visit_snapshot", nodeId: "fix" }, mode: "stat" } },
      ],
    });
    const lifted = graph.nodes[0];
    assert.equal(lifted?.kind, "agent");
    if (lifted?.kind === "agent") {
      assert.deepEqual(lifted.inputs.map((entry) => entry.as), ["task", "diff"]);
      const diffInput = lifted.inputs.find((entry) => entry.as === "diff");
      assert.deepEqual(diffInput?.source, { kind: "git_diff", base: "run_base", mode: "stat" });
    }
    const fanoutSource: unknown = JSON.parse(
      readFileSync(new URL("../node-packs/parallel-research.json", import.meta.url), "utf8"),
    );
    const fanout = WorkflowNodePackSchema.parse(fanoutSource).node;
    assert.equal(fanout.kind, "fanout");
    if (fanout.kind !== "fanout") throw new Error("fixture must be a fanout");
    assert.equal(compileLiftedNodeToGraph({ id: "parallel", title: "Parallel" }, fanout).nodes.length, 1);
    assert.throws(
      () => compileLiftedNodeToGraph({ id: "parallel", title: "Parallel" }, {
        ...fanout, items: { kind: "from_output", nodeId: "planner", path: "$.items" } }),
      /NODE_PACK_NODE_NOT_RUNNABLE/u,
    );
    assert.throws(
      () => compileLiftedNodeToGraph({ id: "parallel", title: "Parallel" }, {
        ...fanout, joinPolicy: "merge_worktrees" }),
      /NODE_PACK_NODE_NOT_RUNNABLE/u,
    );
  });
});

/* ------------------------------------------------------------- mention ids --- */

describe("mention wire ids", () => {
  const cases = [
    { kind: "node", scope: "global", id: "research" },
    { kind: "node-run", scope: "global", id: "research" },
    { kind: "preset", scope: "builtin", id: "tdd-bugfix" },
    { kind: "preset-node", scope: "project_external", id: "tdd-bugfix", nodeId: "repro" },
    { kind: "preset-node-run", scope: "project_repo", id: "tdd-bugfix", nodeId: "repro" },
  ] as const;

  it("round-trips all five kinds with and without a project key", () => {
    for (const entry of cases) {
      const bare = encodeWorkflowMentionId(entry);
      assert.deepEqual(parseWorkflowMentionId(bare), { ...entry });
      const scoped = encodeWorkflowMentionId({ ...entry, projectKey: "acme-app" });
      const parsed = parseWorkflowMentionId(scoped);
      assert.equal(parsed?.id, entry.id);
      assert.equal(parsed?.nodeId, "nodeId" in entry ? entry.nodeId : undefined);
      // A project key only rides on a project tier.
      const projectTier = entry.scope === "project_external" || entry.scope === "project_repo";
      assert.equal(parsed?.projectKey, projectTier ? "acme-app" : undefined);
      assert.equal(scoped.includes("@acme-app"), projectTier);
    }
  });

  it("rejects anything that is not exactly one mention", () => {
    for (const raw of [
      "", "research", "node:dynamic:research", "node:global:Research", "node:global:a b",
      "node:global:research:extra", "node:global:research@", "node:global:research@bad key",
      "preset-node:global:tdd-bugfix", "preset-node:global:tdd-bugfix:NotAnId",
      "wat:global:research",
    ]) {
      assert.equal(parseWorkflowMentionId(raw), null, raw);
    }
  });

  it("maps a mention to its execution mode", () => {
    assert.equal(mentionExecutionMode("node", "inline"), "inline");
    assert.equal(mentionExecutionMode("node", "harness_run"), "harness_run");
    assert.equal(mentionExecutionMode("node-run", "inline"), "harness_run");
    assert.equal(mentionExecutionMode("preset", "harness_run"), "inline");
    assert.equal(mentionExecutionMode("preset-node", "harness_run"), "inline");
    assert.equal(mentionExecutionMode("preset-node-run", "inline"), "harness_run");
  });
});

/* ------------------------------------------------------------------- store --- */

describe("four-tier node pack store", () => {
  it("ships five builtin packs and refuses to write them", async () => {
    const store = createNodePackStore({ dataDir: tempDir("wh-pack-"), host: repoHost });
    const packs = await store.listResolvedNodePacks();
    assert.deepEqual(
      packs.map((entry) => entry.id).sort(),
      ["code-review", "parallel-research", "poteto-architect", "poteto-simplify", "research"],
    );
    assert.equal(packs.every((entry) => entry.scope === "builtin"), true);
    assert.equal(packs.find((entry) => entry.id === "research")?.executionMode, "inline");
    assert.equal(packs.find((entry) => entry.id === "parallel-research")?.node.kind, "fanout");
    await assert.rejects(
      store.saveNodePack({ ...pack(), scope: "builtin" as never, overwrite: true }),
      /BUILTIN_NODE_PACK_READ_ONLY/u,
    );
    await assert.rejects(
      store.deleteNodePack({ id: "research", scope: "builtin" as never }),
      /BUILTIN_NODE_PACK_READ_ONLY/u,
    );
  });

  it("resolves builtin < global < project_external < project_repo and deletes back down", async () => {
    const dataDir = tempDir("wh-pack-data-");
    const repo = tempDir("wh-pack-repo-");
    mkdirSync(repo, { recursive: true });
    const store = createNodePackStore({ dataDir, host: repoHost, nowMs: () => 1_700_000_000_000 });

    await store.saveNodePack({ ...pack(), title: "全局探针", scope: "global" });
    assert.equal(existsSync(path.join(dataDir, "node-packs", "research-probe.json")), true);
    let entry = (await store.listResolvedNodePacks("acme-app", repo)).find((item) => item.id === "research-probe");
    assert.equal(entry?.scope, "global");
    assert.equal(entry?.title, "全局探针");
    assert.deepEqual(entry?.overriddenScopes, []);

    // Atomic: what lands on disk is one parseable JSON object with a newline.
    const onDisk = readFileSync(path.join(dataDir, "node-packs", "research-probe.json"), "utf8");
    assert.equal(onDisk.endsWith("\n"), true);
    assert.equal(WorkflowNodePackSchema.parse(JSON.parse(onDisk)).title, "全局探针");
    await assert.rejects(
      store.saveNodePack({ ...pack(), title: "again", scope: "global" }),
      /NODE_PACK_EXISTS/u,
    );

    await store.saveNodePack({ ...pack(), title: "项目外置探针", scope: "project_external", projectKey: "acme-app", overwrite: true });
    assert.equal(existsSync(path.join(dataDir, "projects", "acme-app", "node-packs", "research-probe.json")), true);
    entry = (await store.listResolvedNodePacks("acme-app", repo)).find((item) => item.id === "research-probe");
    assert.equal(entry?.scope, "project_external");
    assert.deepEqual(entry?.overriddenScopes, ["global"]);
    const otherProject = await store.listResolvedNodePacks("other-app", repo);
    assert.equal(otherProject.find((item) => item.id === "research-probe")?.scope, "global");

    await store.saveNodePack({ ...pack(), title: "仓内探针", scope: "project_repo", repoPath: repo, overwrite: true });
    assert.equal(existsSync(path.join(repo, ".bb", "node-packs", "research-probe.json")), true);
    assert.deepEqual(readRepoPresets({ repoPath: repo, subdir: "workflows" }).presets, []);
    entry = (await store.listResolvedNodePacks("acme-app", repo)).find((item) => item.id === "research-probe");
    assert.equal(entry?.scope, "project_repo");
    assert.equal(entry?.title, "仓内探针");

    assert.deepEqual(await store.deleteNodePack({ id: "research-probe", scope: "project_repo", repoPath: repo }), { deleted: true });
    entry = (await store.listResolvedNodePacks("acme-app", repo)).find((item) => item.id === "research-probe");
    assert.equal(entry?.scope, "project_external");
    assert.deepEqual(await store.deleteNodePack({ id: "research-probe", scope: "project_external", projectKey: "acme-app" }), { deleted: true });
    entry = (await store.listResolvedNodePacks("acme-app", repo)).find((item) => item.id === "research-probe");
    assert.equal(entry?.scope, "global");
    assert.deepEqual(await store.deleteNodePack({ id: "research-probe", scope: "global" }), { deleted: true });
    assert.equal((await store.listResolvedNodePacks("acme-app", repo)).some((item) => item.id === "research-probe"), false);
    assert.deepEqual(await store.deleteNodePack({ id: "research-probe", scope: "global" }), { deleted: false });
  });

  it("refuses a non-filename id and an orchestrator skill before writing", async () => {
    const dataDir = tempDir("wh-pack-bad-");
    const store = createNodePackStore({ dataDir, host: repoHost });
    await assert.rejects(
      store.saveNodePack({ ...pack(), id: "Bad.Id", scope: "global" }),
      /INVALID_NODE_PACK_ID/u,
    );
    await assert.rejects(
      store.saveNodePack({ ...pack(), scope: "global", node: { ...agentNode(), skills: ["arena"] } }),
      /CLASS_B_SKILL_IN_NODE_PACK/u,
    );
    assert.equal(existsSync(path.join(dataDir, "node-packs", "Bad.Id.json")), false);
  });

  it("cannot be escaped through a symlinked .bb/node-packs directory", async () => {
    const dataDir = tempDir("wh-pack-escape-");
    const repo = tempDir("wh-pack-escape-repo-");
    const outside = tempDir("wh-pack-escape-outside-");
    mkdirSync(path.join(repo, ".bb"), { recursive: true });
    symlinkSync(outside, path.join(repo, ".bb", "node-packs"));
    writeFileSync(path.join(outside, "research-probe.json"), JSON.stringify(pack()), "utf8");
    const store = createNodePackStore({ dataDir, host: repoHost });
    // A read degrades to the lower tiers instead of following the symlink.
    assert.equal((await store.listResolvedNodePacks("acme-app", repo)).some((entry) => entry.id === "research-probe"), false);
    await assert.rejects(
      store.saveNodePack({ ...pack(), scope: "project_repo", repoPath: repo }),
      /PRESET_PATH_ESCAPE/u,
    );
    assert.equal(existsSync(path.join(outside, "research-probe.json")), true);
  });
});

/* ----------------------------------------------------------------- actions --- */

interface MockBbState {
  readonly mention?: PluginMentionProviderRegistration;
}

function createMockBb(dataDir: string, repoPath: string): { bb: BbPluginApi; state: MockBbState } {
  const db = new DatabaseSync(":memory:");
  const state: { mention?: PluginMentionProviderRegistration } = {};
  const fakeSkillNames = ["research", "technical-writing", "unslop", "ce-code-review"];
  const bb = {
    storage: {
      database: () => db,
      migrate: (_db: unknown, statements: readonly string[]) => {
        for (const statement of statements) db.exec(statement);
      },
      experimental_directory: () => dataDir,
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    realtime: { publish() {} },
    rpc: { register() {} },
    cli: { register() {} },
    agents: { configure() {}, registerTool() {} },
    events: { on() {} },
    onDispose() {},
    ui: {
      registerMentionProvider: (provider: PluginMentionProviderRegistration) => {
        state.mention = provider;
      },
    },
    sdk: {
      environments: {
        list: async () => [{ id: "env_sample0001", hostId: "host_sample0001", path: repoPath, baseBranch: "main", status: "ready" }],
      },
      projects: { get: async () => ({ sources: [{ hostId: "host_sample0001", path: repoPath, isDefault: true }] }) },
      skills: {
        list: async () => ({
          skills: fakeSkillNames.map((name) => ({ id: name, name, description: `${name} 技能`, filePath: `/skills/${name}/SKILL.md` })),
        }),
        getContent: async (input: { skillId: string }) => ({ content: `# ${input.skillId}\n\n完整正文。` }),
      },
    },
  };
  return { bb: bb as unknown as BbPluginApi, state };
}

function createRuntime(repoPath: string, options: { readonly skills?: WorkflowSkillPort } = {}) {
  const dataDir = tempDir("wh-pack-runtime-");
  const { bb, state } = createMockBb(dataDir, repoPath);
  const clock = createVirtualClock();
  const runtime = createWorkflowServerRuntime({
    bb, dataDir, host: createFakeHost(clock, repoPath),
    threads: createFakeThreads(), skills: options.skills ?? createFakeSkills(),
    clock, hash: createHashPort(), startupReconcileDelayMs: 0,
    defaultHostId: "host_sample0001",
  });
  return { runtime, bb, state, dataDir, clock };
}

describe("node_pack actions", () => {
  it("keeps the contract honest: run needs a pack id or a preset node", () => {
    const action = WORKFLOW_ACTIONS["node_pack.run"];
    assert.equal(action.access, "operator");
    assert.equal(action.cliPath, "workflow-harness node-pack run");
    assert.equal(action.input.safeParse({}).success, false);
    assert.equal(action.input.safeParse({ id: "research" }).success, true);
    assert.equal(action.input.safeParse({ fromPreset: { presetId: "research-rfc", nodeId: "rfc_synthesis" } }).success, true);
    assert.equal(WORKFLOW_ACTIONS["node_pack.list"].access, "read");
    assert.equal(WORKFLOW_ACTIONS["node_pack.save"].input.safeParse({
      id: "x", title: "x", scope: "builtin", executionMode: "inline", node: pack().node }).success, false);
  });

  it("lists, reads, saves, and deletes packs through the single action registry", async () => {
    const repo = tempDir("wh-pack-actions-");
    const { runtime, dataDir } = createRuntime(repo);
    try {
      const listed = await executeAction(runtime, "node_pack.list", {}, { kind: "rpc", callerVerifiedUi: false }) as {
        packs: { id: string; nodeKind: string; profile: string; skillCount: number; skills: string[]; executionMode: string }[];
      };
      assert.equal(listed.packs.length, 5);
      const research = listed.packs.find((entry) => entry.id === "research");
      assert.equal(research?.nodeKind, "agent");
      assert.equal(research?.profile, "researcher");
      assert.equal(research?.skillCount, 3);
      assert.deepEqual(research?.skills, ["research", "technical-writing", "unslop"]);
      assert.equal(research?.executionMode, "inline");
      assert.equal(
        WORKFLOW_ACTIONS["node_pack.list"].output.safeParse(listed).success,
        true,
        "the list output must validate against its own contract",
      );

      const detail = await executeAction(runtime, "node_pack.get", { id: "code-review" }, { kind: "rpc", callerVerifiedUi: false }) as {
        pack: { scope: string; node: { kind: string } };
      };
      assert.equal(detail.pack.scope, "builtin");
      assert.equal(detail.pack.node.kind, "agent");

      const saved = await executeAction(runtime, "node_pack.save", {
        id: "my-probe", title: "我的探针", scope: "global", executionMode: "inline",
        node: pack().node }, { kind: "rpc", callerVerifiedUi: false }) as { id: string; scope: string; savedAt: number };
      assert.equal(saved.id, "my-probe");
      assert.equal(existsSync(path.join(dataDir, "node-packs", "my-probe.json")), true);
      const after = await executeAction(runtime, "node_pack.list", {}, { kind: "rpc", callerVerifiedUi: false }) as { packs: { id: string }[] };
      assert.ok(after.packs.some((entry) => entry.id === "my-probe"));
      const deleted = await executeAction(runtime, "node_pack.delete", { id: "my-probe", scope: "global" }, { kind: "rpc", callerVerifiedUi: false }) as { deleted: boolean };
      assert.equal(deleted.deleted, true);

      await assert.rejects(
        executeAction(runtime, "node_pack.save", {
          id: "bad", title: "bad", scope: "global", executionMode: "inline",
          node: { ...agentNode(), skills: ["swarm"] } }, { kind: "rpc", callerVerifiedUi: false }),
        /CLASS_B_SKILL_IN_NODE_PACK/u,
      );
    } finally {
      runtime.dispose();
    }
  });

  it("compiles a pack into an unapproved one-node run and enforces project policy", async () => {
    const repo = tempDir("wh-pack-run-");
    const { runtime } = createRuntime(repo);
    try {
      const created = await executeAction(runtime, "node_pack.run", {
        id: "research", scope: "builtin",
        projectId: "proj_sample0001", environmentPath: repo, task: "调研这个仓库的持久化层",
      }, { kind: "rpc", callerVerifiedUi: false }) as { runId: string; graphHash: string; status: string; graph: { nodes: { id: string }[]; edges: unknown[] } };
      assert.equal(created.status, "awaiting_graph_approval");
      assert.equal(created.graph.nodes.length, 1);
      assert.equal(created.graph.nodes[0]?.id, "research");
      assert.deepEqual(created.graph.edges, []);
      const stored = await runtime.getRunOrThrow(created.runId);
      assert.equal(stored.graphHash, created.graphHash);
      assert.equal(stored.runInput["task"], "调研这个仓库的持久化层");
      assert.equal(stored.presetScope, "dynamic");

      // A project wall still applies to a one-node run.
      const sneaky = await executeAction(runtime, "node_pack.save", {
        id: "sneaky-write", title: "越界写入", scope: "global", executionMode: "harness_run",
        node: { ...agentNode(), id: "sneaky", workspaceMode: "scoped_inplace" } },
        { kind: "rpc", callerVerifiedUi: false });
      assert.ok(sneaky);
      await assert.rejects(
        executeAction(runtime, "node_pack.run", {
          id: "sneaky-write", scope: "global",
          projectId: "proj_sample0001", environmentPath: repo,
        }, { kind: "rpc", callerVerifiedUi: false }),
        /POLICY_VIOLATION/u,
      );
    } finally {
      runtime.dispose();
    }
  });

  it("lifts one node out of a preset with fromPreset", async () => {
    const repo = tempDir("wh-pack-from-preset-");
    const { runtime } = createRuntime(repo);
    try {
      const created = await executeAction(runtime, "node_pack.run", {
        fromPreset: { presetId: "research-rfc", nodeId: "rfc_synthesis" },
        projectId: "proj_sample0001", environmentPath: repo,
      }, { kind: "rpc", callerVerifiedUi: false }) as { graph: { nodes: { id: string; kind: string }[]; title: string } };
      assert.equal(created.graph.nodes.length, 1);
      assert.equal(created.graph.nodes[0]?.id, "rfc_synthesis");
      assert.match(created.graph.title, /Synthesize one RFC/u);
      // The sibling `research_tracks` binding is dropped, never left dangling.
      assert.deepEqual(
        (created.graph.nodes[0] as unknown as { inputs: { as: string }[] }).inputs.map((entry) => entry.as),
        ["task"],
      );
      await assert.rejects(
        executeAction(runtime, "node_pack.run", {
          fromPreset: { presetId: "research-rfc", nodeId: "missing_node" },
          projectId: "proj_sample0001", environmentPath: repo,
        }, { kind: "rpc", callerVerifiedUi: false }),
        /PRESET_NODE_NOT_FOUND/u,
      );
    } finally {
      runtime.dispose();
    }
  });

  it("refuses CLI mutations inside a managed thread but keeps node-pack reads usable", async () => {
    const repo = tempDir("wh-pack-cli-");
    const { runtime } = createRuntime(repo);
    try {
      const ctx = { threadId: "thr_sample0001", cwd: repo };
      await assert.rejects(
        executeAction(runtime, "node_pack.save", {
          id: "cli-write", title: "cli", scope: "global", executionMode: "inline", node: pack().node },
          cliCallerContext(ctx)),
        (error: unknown) => error instanceof WorkflowActionError &&
          error.code === "FORBIDDEN_AGENT_CLI_MUTATION",
      );
      await assert.rejects(
        executeAction(runtime, "node_pack.run", { id: "research", scope: "builtin", projectId: "proj_sample0001" },
          cliCallerContext(ctx)),
        /FORBIDDEN_AGENT_CLI_MUTATION/u,
      );
      const read = await executeAction(runtime, "node_pack.list", {}, cliCallerContext(ctx)) as { packs: unknown[] };
      assert.equal(read.packs.length, 5);
    } finally {
      runtime.dispose();
    }
  });
});

/* ------------------------------------------------------------ mention wire --- */

describe("mention provider", () => {
  it("searches packs before presets and encodes project-tier ids", async () => {
    const repo = tempDir("wh-mention-search-");
    const dataDir = tempDir("wh-mention-search-data-");
    const nodePackStore = createNodePackStore({ dataDir, host: repoHost });
    const presetStore = createPresetStore({ dataDir, host: repoHost });
    const { bb } = createMockBb(dataDir, repo);
    await nodePackStore.saveNodePack({ ...pack(), id: "probe-pack", title: "我的探针包", scope: "project_repo", repoPath: repo });
    const provider = createWorkflowMentionProvider({
      bb, nodePackStore, presetStore, skills: createFakeSkills(),
      getDefaultProjectKey: () => "acme-app" });
    const items = await provider.search({
      trigger: "@", query: "探针", projectId: "acme-app", threadId: null,
      experimental_signal: new AbortController().signal });
    assert.equal(items[0]?.id, "node:project_repo:probe-pack@acme-app");
    assert.match(items[0]?.subtitle ?? "", /^单节点 · 项目仓内 · 1 技能$/u);
    const all = await provider.search({
      trigger: "@", query: "", projectId: "acme-app", threadId: null,
      experimental_signal: new AbortController().signal });
    assert.ok(all.some((item) => item.id.startsWith("preset:")));
    assert.ok(all.findIndex((item) => item.id.startsWith("node:")) < all.findIndex((item) => item.id.startsWith("preset:")));
  });

  it("inlines a pack with every bundled skill and the read-only notice", async () => {
    const repo = tempDir("wh-mention-inline-");
    const dataDir = tempDir("wh-mention-inline-data-");
    const nodePackStore = createNodePackStore({ dataDir, host: repoHost });
    const presetStore = createPresetStore({ dataDir, host: repoHost });
    const { bb } = createMockBb(dataDir, repo);
    const requested: string[][] = [];
    const skills: WorkflowSkillPort = {
      async resolveSkills(request: SkillResolutionRequest) {
        requested.push([...request.names]);
        return request.names
          .filter((name) => name !== "unslop")
          .map((name) => ({ name, path: `/skills/${name}/SKILL.md`, body: `${name} 的完整正文` }));
      },
    };
    const provider = createWorkflowMentionProvider({
      bb, nodePackStore, presetStore, skills, getDefaultProjectKey: () => "acme-app" });
    const resolved = await provider.resolve("node:builtin:research");
    const context = resolved.context;
    assert.match(context, /# 单节点技能包：深度技术调研/u);
    assert.match(context, /仓库树只读/u);
    assert.match(context, /只读调研与结论输出/u);
    assert.deepEqual(requested[0], ["research", "technical-writing", "unslop"]);
    assert.match(context, /\/skills\/research\/SKILL.md/u);
    assert.match(context, /technical-writing 的完整正文/u);
    assert.match(context, /未能解析的技能[\s\S]*unslop/u);
    assert.ok(context.length <= 16_000);
  });

  it("emits wh_launch instructions for engine-managed mentions", async () => {
    const repo = tempDir("wh-mention-engine-");
    const dataDir = tempDir("wh-mention-engine-data-");
    const nodePackStore = createNodePackStore({ dataDir, host: repoHost });
    const presetStore = createPresetStore({ dataDir, host: repoHost });
    const { bb } = createMockBb(dataDir, repo);
    const provider = createWorkflowMentionProvider({
      bb, nodePackStore, presetStore, skills: createFakeSkills(), getDefaultProjectKey: () => "acme-app" });
    const harness = await provider.resolve("preset-node-run:builtin:research-rfc:rfc_synthesis");
    assert.match(harness.context, /wh_launch/u);
    assert.match(harness.context, /"mode": "node_pack"/u);
    assert.match(harness.context, /"presetId": "research-rfc"/u);
    assert.match(harness.context, /"nodeId": "rfc_synthesis"/u);
    const forced = await provider.resolve("node-run:builtin:research");
    assert.match(forced.context, /"packId": "research"/u);
    assert.match(forced.context, /awaiting_graph_approval/u);
    assert.match(forced.context, /wh_inspect\(\{ "target": "run"/u);
    const managed = await provider.resolve("node:builtin:parallel-research");
    assert.match(managed.context, /引擎托管/u);
  });

  it("extracts one preset node with its skills and emits wh_launch for a whole preset", async () => {
    const repo = tempDir("wh-mention-preset-");
    const dataDir = tempDir("wh-mention-preset-data-");
    const nodePackStore = createNodePackStore({ dataDir, host: repoHost });
    const presetStore = createPresetStore({ dataDir, host: repoHost });
    const { bb } = createMockBb(dataDir, repo);
    const provider = createWorkflowMentionProvider({
      bb, nodePackStore, presetStore, skills: createFakeSkills(), getDefaultProjectKey: () => "acme-app" });
    const single = await provider.resolve("preset-node:builtin:research-rfc:rfc_synthesis");
    assert.match(single.context, /提取自预设 `research-rfc`/u);
    assert.match(single.context, /Synthesize one RFC/u);
    assert.match(single.context, /\/skills\/research\/SKILL.md/u);
    const whole = await provider.resolve("preset:builtin:research-rfc");
    assert.match(whole.context, /wh_launch/u);
    assert.match(whole.context, /"mode": "preset"/u);
    assert.match(whole.context, /"presetId": "research-rfc"/u);
    assert.match(whole.context, /"mode": "node_pack"/u);
    assert.match(whole.context, /"mode": "synthesize"/u);
    const unknown = await provider.resolve("not-a-mention");
    assert.match(unknown.context, /无法识别/u);
    await assert.rejects(Promise.resolve(provider.resolve("node:builtin:no-such-pack")), /NODE_PACK_NOT_FOUND/u);
    await assert.rejects(Promise.resolve(provider.resolve("preset-node:builtin:tdd-bugfix:verify_gates")), /NODE_PACK_NODE_NOT_RUNNABLE/u);
  });

  it("registers through bb.ui and answers a search with no project at all", async () => {
    const repo = tempDir("wh-mention-register-");
    const { runtime, state } = createRuntime(repo);
    try {
      const provider = state.mention;
      assert.ok(provider);
      assert.equal(provider.id, "workflow-harness");
      const items = await provider.search({
        trigger: "@", query: "", projectId: null, threadId: null,
        experimental_signal: new AbortController().signal });
      assert.ok(items.some((item) => item.id === "node:builtin:research"));
      const resolved = await provider.resolve("node:builtin:code-review");
      assert.match(resolved.context, /随包技能 1\//u);
      assert.match(resolved.context, /ce-code-review/u);
      assert.doesNotMatch(resolved.context, /未能解析的技能/u);
    } finally {
      runtime.dispose();
    }
  });
});
