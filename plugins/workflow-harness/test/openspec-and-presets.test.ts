import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { canonicalJsonStringify } from "../lib/canonical-json.ts";
import { compileWorkflowSpec, WorkflowSpecSchema } from "../lib/compile-spec.ts";
import type { WorkflowGraph } from "../lib/graph-ir.ts";
import { DEFAULT_GLOBAL_POLICY, GlobalPolicySchema, validateGraphAgainstPolicy, type GlobalPolicy } from "../lib/policy.ts";
import { createWorkflowEngine, type StepResult, type WorkflowEngine } from "../kernel/engine.ts";
import { EngineError } from "../kernel/execution.ts";
import type { WorkflowRunRecord } from "../kernel/ports.ts";
import {
  archiveChange,
  createChange,
  executeOpenSpecOp,
  findArchivedChanges,
  listChanges,
  openSpecRootFor,
  projectKeyForRepo,
  readChange,
  resolveOpenSpecRoot,
  updateFile,
  validateChange,
} from "../host/openspec/index.ts";
import { deleteRepoPreset, readRepoPresets, writeRepoPreset } from "../host/presets/repo-presets.ts";
import { createPresetStore } from "../server/preset-store.ts";
import { createTestPorts, type TestPorts } from "./support/kernel-fakes.ts";

/**
 * M2-A: the optional OpenSpec host module and the two remaining flagship presets.
 *
 * The OpenSpec half proves the default external root never writes into the
 * checkout, that a symlink or a `..` cannot leave it, and that replaying an
 * archive after a crash is a success. The preset half proves both new presets
 * compile, pass the default policy, are listed by the store, and that the full
 * `openspec-delivery` run — wave expansion, 2-strike replan, remediation, panel
 * re-review, UI sign-off — reaches `succeeded` exactly once.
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

function presetDocument(file: string): unknown {
  return JSON.parse(readFileSync(new URL(`../presets/${file}`, import.meta.url), "utf8"));
}

function presetGraph(file: string): WorkflowGraph {
  return compileWorkflowSpec(WorkflowSpecSchema.parse(presetDocument(file)));
}

/* --------------------------------------------- external root and CRUD ----- */

describe("openspec host · external root, CRUD, and validation", () => {
  it("keeps every artifact outside the repository and never creates openspec/ in it", async () => {
    const repo = tempDir("wh-os-repo-");
    const data = tempDir("wh-os-data-");
    const root = resolveOpenSpecRoot({ repoPath: repo, hostDataDir: data });

    assert.equal(root.location, "external_managed");
    assert.equal(root.exists, false);
    assert.equal(root.openspecRoot, path.join(data, "openspec", projectKeyForRepo(repo)));
    assert.equal(projectKeyForRepo(repo), root.projectKey, "the derived key is stable");

    const created = createChange({ root, changeId: "add-notifications", title: "Add notifications" });
    assert.equal(created.created, true);
    assert.deepEqual(created.written, ["proposal.md", "tasks.md"]);
    assert.equal(existsSync(path.join(repo, "openspec")), false, "the checkout stays untouched");

    updateFile({
      root, changeId: "add-notifications", relativePath: "tasks.md",
      content: "# Tasks\n\n- [x] Add the notification port\n- [x] Wire the notifier\n",
    });
    const specWrite = updateFile({
      root, changeId: "add-notifications", relativePath: "specs/notify/spec.md",
      content: "# notify\n\n## ADDED Requirements\n\n- Deliver one message per event.\n",
    });
    assert.equal(specWrite.created, true);
    assert.equal(specWrite.relativePath, "specs/notify/spec.md");

    const listed = listChanges(root);
    assert.deepEqual(listed.map((change) => change.id), ["add-notifications"]);
    assert.equal(listed[0]?.hasProposal, true);
    assert.equal(listed[0]?.hasTasks, true);
    assert.deepEqual(listed[0]?.tasks, { total: 2, completed: 2, open: 0 });
    assert.deepEqual(listed[0]?.specFiles, ["notify/spec.md"]);

    const read = readChange({ root, changeId: "add-notifications" });
    assert.equal(read.exists, true);
    assert.match(read.files.proposal ?? "", /## Why/u);
    assert.deepEqual(Object.keys(read.files.specs), ["notify/spec.md"]);
    assert.equal(read.truncated, false);

    const validated = await validateChange({ root, changeId: "add-notifications" });
    assert.equal(validated.ok, true, validated.report);
    assert.deepEqual(validated.issues, []);
    assert.equal(validated.cliVersion, null, "the CLI probe is opt-in");

    const op = await executeOpenSpecOp(
      { repoPath: repo, op: "validate", changeId: "add-notifications" },
      { hostDataDir: data },
    );
    assert.equal(op.ok, true);
    assert.equal(op.op, "validate");
    assert.equal(op.archivedPath, null);
    assert.match(op.outputDigest ?? "", /^[0-9a-f]{64}$/u);
    assert.equal(existsSync(path.join(repo, "openspec")), false);

    assert.throws(
      () => createChange({ root, changeId: "add-notifications" }),
      /OPENSPEC_CHANGE_EXISTS/u,
    );
  });

  it("honors an explicit in-repo root and a repository that already adopted OpenSpec", () => {
    const repo = tempDir("wh-os-adopted-");
    const data = tempDir("wh-os-data-");
    const inRepo = path.join(realpathSync(repo), "openspec");
    mkdirSync(path.join(inRepo, "changes", "existing-change"), { recursive: true });
    writeFileSync(path.join(inRepo, "changes", "existing-change", "proposal.md"), "# x\n", "utf8");

    const auto = resolveOpenSpecRoot({ repoPath: repo, hostDataDir: data });
    assert.equal(auto.location, "in_repo");
    assert.equal(auto.openspecRoot, inRepo);
    assert.equal(auto.exists, true);

    const forced = resolveOpenSpecRoot({ repoPath: repo, hostDataDir: data, mode: "external" });
    assert.equal(forced.location, "external_managed");
    assert.notEqual(forced.openspecRoot, inRepo);

    const explicit = resolveOpenSpecRoot({ repoPath: repo, hostDataDir: data, mode: "in_repo" });
    assert.equal(explicit.openspecRoot, inRepo);
  });

  it("rejects an incomplete change: open boxes, missing artifacts, empty sections", async () => {
    const repo = tempDir("wh-os-repo-");
    const data = tempDir("wh-os-data-");
    const root = resolveOpenSpecRoot({ repoPath: repo, hostDataDir: data });
    const changePath = createChange({ root, changeId: "half-done" }).changePath;

    const fresh = await validateChange({ root, changeId: "half-done" });
    assert.equal(fresh.ok, false);
    assert.deepEqual(fresh.issues.map((issue) => issue.code), ["unchecked_tasks"]);

    updateFile({ root, changeId: "half-done", relativePath: "tasks.md", content: "# Tasks\n\nNo boxes here.\n" });
    const noBoxes = await validateChange({ root, changeId: "half-done" });
    assert.deepEqual(noBoxes.issues.map((issue) => issue.code), ["missing_tasks"]);

    updateFile({ root, changeId: "half-done", relativePath: "tasks.md", content: "# Tasks\n\n- [x] done\n" });
    updateFile({ root, changeId: "half-done", relativePath: "proposal.md", content: "# t\n\n## Why\n\n## Impact\n\n- x\n" });
    const emptySection = await validateChange({ root, changeId: "half-done" });
    assert.deepEqual(emptySection.issues.map((issue) => issue.code), ["empty_section"]);
    assert.match(emptySection.issues[0]?.message ?? "", /"Why"/u);

    updateFile({ root, changeId: "half-done", relativePath: "proposal.md", content: "# t\n\n## Why\n\nBecause.\n" });
    rmSync(path.join(changePath, "proposal.md"));
    const missing = await validateChange({ root, changeId: "half-done" });
    assert.deepEqual(missing.issues.map((issue) => issue.code), ["missing_artifact"]);
    assert.equal(missing.ok, false);

    const absent = await validateChange({ root, changeId: "never-created" });
    assert.deepEqual(absent.issues.map((issue) => issue.code), ["change_not_found"]);
  });
});

/* ---------------------------------------------------------- archive ----- */

describe("openspec host · idempotent archive", () => {
  it("archives once, then replays a crash without failing the delivery", () => {
    const repo = tempDir("wh-os-repo-");
    const data = tempDir("wh-os-data-");
    const root = resolveOpenSpecRoot({ repoPath: repo, hostDataDir: data });
    const { changePath } = createChange({ root, changeId: "archive-me" });

    const first = archiveChange({ root, changeId: "archive-me", dateKey: "2026-02-03" });
    assert.equal(first.archived, true);
    assert.equal(first.idempotent, false);
    assert.equal(first.movedFrom, changePath);
    assert.equal(first.archivedPath, path.join(root.archiveDir, "2026-02-03-archive-me"));
    assert.equal(existsSync(changePath), false);
    assert.equal(existsSync(first.archivedPath ?? ""), true);
    assert.deepEqual(listChanges(root), [], "an archived change is no longer live");

    const replay = archiveChange({ root, changeId: "archive-me" });
    assert.equal(replay.archived, true, "replay after a crash is a success");
    assert.equal(replay.idempotent, true);
    assert.equal(replay.archivedPath, first.archivedPath);

    const discovered = findArchivedChanges(root, "archive-me");
    assert.deepEqual(discovered.map((entry) => entry.dateKey), ["2026-02-03"]);

    assert.deepEqual(
      archiveChange({ root, changeId: "never-existed" }),
      {
        archived: false, idempotent: false, archivedPath: null, movedFrom: null,
        report: `OPENSPEC_CHANGE_NOT_FOUND: never-existed is not under ${root.changesDir}`,
      },
    );
    assert.throws(
      () => archiveChange({ root, changeId: "archive-me", dateKey: "03/02/2026" }),
      /OPENSPEC_INVALID_ARCHIVE_DATE/u,
    );
  });

  it("archives through the RPC dispatcher and reports the path", async () => {
    const repo = tempDir("wh-os-repo-");
    const data = tempDir("wh-os-data-");
    const root = resolveOpenSpecRoot({ repoPath: repo, hostDataDir: data });
    createChange({ root, changeId: "ship-it" });

    const archived = await executeOpenSpecOp(
      { repoPath: repo, op: "archive", changeId: "ship-it" },
      { hostDataDir: data },
    );
    assert.equal(archived.ok, true);
    assert.equal(archived.op, "archive");
    assert.ok(archived.archivedPath?.includes(`${path.sep}changes${path.sep}archive${path.sep}`));
    assert.equal(existsSync(archived.archivedPath ?? ""), true);
    assert.equal(existsSync(path.join(repo, "openspec")), false);
  });
});

/* ------------------------------------------------------- containment ----- */

describe("openspec host · symlink and traversal containment", () => {
  it("refuses a symlinked change directory pointing outside the root", () => {
    const repo = tempDir("wh-os-repo-");
    const data = tempDir("wh-os-data-");
    const outside = tempDir("wh-os-outside-");
    writeFileSync(path.join(outside, "proposal.md"), "# leaked\n", "utf8");
    const root = resolveOpenSpecRoot({ repoPath: repo, hostDataDir: data });
    mkdirSync(root.changesDir, { recursive: true });
    symlinkSync(outside, path.join(root.changesDir, "evil"), "dir");

    assert.throws(
      () => readChange({ root, changeId: "evil" }),
      /OPENSPEC_SYMLINK_ESCAPE/u,
    );
    assert.throws(
      () => archiveChange({ root, changeId: "evil" }),
      /OPENSPEC_SYMLINK_ESCAPE/u,
    );
  });

  it("refuses a symlinked specs directory inside an otherwise real change", () => {
    const repo = tempDir("wh-os-repo-");
    const data = tempDir("wh-os-data-");
    const outside = tempDir("wh-os-outside-");
    writeFileSync(path.join(outside, "spec.md"), "# leaked\n", "utf8");
    const root = resolveOpenSpecRoot({ repoPath: repo, hostDataDir: data });
    const { changePath } = createChange({ root, changeId: "linked-specs" });
    symlinkSync(outside, path.join(changePath, "specs"), "dir");

    assert.throws(
      () => readChange({ root, changeId: "linked-specs" }),
      /OPENSPEC_SYMLINK_ESCAPE/u,
    );
  });

  it("refuses a symlinked spec root", () => {
    const repo = tempDir("wh-os-repo-");
    const data = tempDir("wh-os-data-");
    const outside = tempDir("wh-os-outside-");
    symlinkSync(outside, path.join(repo, "openspec"), "dir");

    assert.throws(
      () => resolveOpenSpecRoot({ repoPath: repo, hostDataDir: data, mode: "in_repo" }),
      /OPENSPEC_SYMLINK_ROOT|OPENSPEC_SYMLINK_ESCAPE/u,
    );
  });

  it("rejects traversal in change ids and change-relative file paths", async () => {
    const repo = tempDir("wh-os-repo-");
    const data = tempDir("wh-os-data-");
    const root = resolveOpenSpecRoot({ repoPath: repo, hostDataDir: data });
    createChange({ root, changeId: "safe-change" });

    for (const badId of ["../escape", "/abs", "Upper", "a/b", "a..b", "", "x".repeat(81)]) {
      assert.throws(
        () => readChange({ root, changeId: badId }),
        /OPENSPEC_INVALID_CHANGE_ID/u,
        `change id ${JSON.stringify(badId)} must be refused`,
      );
    }
    await assert.rejects(
      executeOpenSpecOp({ repoPath: repo, op: "validate", changeId: "../escape" }, { hostDataDir: data }),
      /OPENSPEC_INVALID_CHANGE_ID/u,
    );
    for (const badPath of ["../proposal.md", "/etc/passwd", "specs/../../x.md", "notes.md", "specs/x/spec.txt"]) {
      assert.throws(
        () => updateFile({ root, changeId: "safe-change", relativePath: badPath, content: "x" }),
        /OPENSPEC_INVALID_FILE_PATH/u,
        `file path ${JSON.stringify(badPath)} must be refused`,
      );
    }
  });

  it("resolves one stable key per repository and refuses an unsafe data directory", () => {
    const repo = tempDir("wh-os-repo-");
    const data = tempDir("wh-os-data-");
    assert.equal(projectKeyForRepo(repo), projectKeyForRepo(`${repo}/`));
    assert.match(projectKeyForRepo(repo), /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u);
    assert.throws(() => openSpecRootFor(repo, { hostDataDir: "" }), /OPENSPEC_INVALID_HOST_DATA_DIR/u);
    assert.throws(
      () => resolveOpenSpecRoot({ repoPath: repo, hostDataDir: data, projectKey: "../evil" }),
      /OPENSPEC_INVALID_PROJECT_KEY/u,
    );
  });
});

/* ------------------------------------------------------------ presets ----- */

const presetHost = {
  readRepoPresets: async (input: { repoPath: string }) => readRepoPresets(input),
  writeRepoPreset: async (input: { repoPath: string; id: string; json: string }) => writeRepoPreset(input),
  deleteRepoPreset: async (input: { repoPath: string; id: string }) => deleteRepoPreset(input),
};

const PRESET_FILES = ["openspec-delivery.json", "poteto-engineering.json", "research-rfc.json"] as const;

describe("builtin presets · openspec-delivery and research-rfc", () => {
  it("compiles and passes the default policy", () => {
    for (const file of PRESET_FILES) {
      const graph = presetGraph(file);
      const validation = validateGraphAgainstPolicy(graph, DEFAULT_GLOBAL_POLICY);
      assert.equal(validation.ok, true, `${file}: ${JSON.stringify(validation.violations)}`);
    }
  });

  it("expresses the whole OpenSpec delivery contract", () => {
    const graph = presetGraph("openspec-delivery.json");
    const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
    const edge = (from: string, to: string): boolean =>
      graph.edges.some((candidate) => candidate.from === from && candidate.to === to);

    const specReview = nodes.get("spec_review");
    assert.equal(specReview?.kind, "agent");
    if (specReview?.kind === "agent") {
      assert.equal(specReview.profile, "reviewer_strong");
      assert.equal(specReview.workspaceMode, "repo_tree_readonly");
      assert.deepEqual(specReview.skills, ["in-your-own-words", "principle-model-the-domain"]);
      assert.ok(specReview.inputs.some((input) => input.source.kind === "openspec_read"));
    }

    const plan = nodes.get("plan_waves");
    assert.equal(plan?.kind, "agent");
    if (plan?.kind === "agent") {
      assert.equal(plan.profile, "planner");
      assert.equal(plan.workspaceMode, "repo_tree_readonly");
      assert.deepEqual(plan.skills, ["principle-sequence-verifiable-units"]);
      assert.equal(plan.commitReducer, "expand_wave_plan");
    }

    const approve = nodes.get("approve_plan");
    assert.equal(approve?.kind, "human_gate");
    if (approve?.kind === "human_gate") {
      assert.equal(approve.gateKind, "approve_graph");
      assert.equal(approve.policy, "ui_only");
    }

    const milestone = nodes.get("milestone_gates");
    assert.equal(milestone?.kind, "host_exec");
    if (milestone?.kind === "host_exec") {
      assert.equal(milestone.operation.kind, "project_gates");
      if (milestone.operation.kind === "project_gates") assert.equal(milestone.operation.tier, "milestone");
      assert.equal(milestone.executionMode, "async_host_job");
    }

    for (const panelId of ["blind_review", "blind_review_again"]) {
      const panel = nodes.get(panelId);
      assert.equal(panel?.kind, "fanout", panelId);
      if (panel?.kind !== "fanout") continue;
      assert.equal(panel.workspaceMode, "repo_tree_readonly");
      assert.equal(panel.joinPolicy, "collect");
      assert.equal(panel.commitReducer, "review_verdict");
      assert.equal(panel.maxConcurrency, 2);
      assert.equal(panel.items.kind, "static");
      if (panel.items.kind === "static") assert.equal(panel.items.entries.length, 2);
      assert.equal(panel.child.profile, "reviewer_strong");
      assert.equal(panel.child.heterogeneity?.heterogeneousSeats, true);
      assert.equal(panel.child.heterogeneity?.mode, "require");
      assert.deepEqual(panel.child.skills, ["blast-radius"]);
      assert.equal(panel.child.threadReuse?.mode, "reuse_last_visit");
      assert.equal(panel.child.threadReuse?.maxReuses, 3);
    }

    const loop = nodes.get("remediation_loop");
    assert.equal(loop?.kind, "router");
    if (loop?.kind === "router") {
      assert.equal(loop.onMaxVisits, "escalate_human_gate");
      assert.ok(loop.maxVisits >= 2 && loop.maxVisits <= 3);
    }
    const remediate = nodes.get("remediate");
    assert.equal(remediate?.kind, "agent");
    if (remediate?.kind === "agent") {
      assert.equal(remediate.workspaceMode, "scoped_inplace");
      assert.deepEqual(remediate.skills, ["tdd", "principle-fix-root-causes"]);
    }
    assert.equal(nodes.get("reverify_gates")?.kind, "host_exec");
    assert.ok(edge("remediate", "reverify_gates") && edge("reverify_gates", "blind_review_again"));

    const simplify = nodes.get("simplify");
    assert.equal(simplify?.kind, "agent");
    if (simplify?.kind === "agent") {
      assert.equal(simplify.profile, "coder_fast");
      assert.equal(simplify.workspaceMode, "shared_checkout");
      assert.deepEqual(simplify.skills, ["no-comments", "principle-subtract-before-you-add"]);
    }

    const archive = nodes.get("archive_spec");
    assert.equal(archive?.kind, "host_exec");
    if (archive?.kind === "host_exec") {
      assert.equal(archive.workspaceMode, "shared_checkout");
      assert.equal(archive.operation.kind, "openspec_op");
      if (archive.operation.kind === "openspec_op") {
        assert.equal(archive.operation.op, "archive");
        assert.equal(archive.operation.changeIdFrom, "run.changeId");
      }
    }

    const finalGates = nodes.get("final_gates");
    assert.equal(finalGates?.kind, "host_exec");
    if (finalGates?.kind === "host_exec" && finalGates.operation.kind === "project_gates") {
      assert.equal(finalGates.operation.tier, "milestone");
    }

    const signoff = nodes.get("delivery_signoff");
    assert.equal(signoff?.kind, "human_gate");
    if (signoff?.kind === "human_gate") {
      assert.equal(signoff.gateKind, "delivery_signoff");
      assert.equal(signoff.policy, "ui_only");
    }
    const commit = nodes.get("commit_delivery");
    assert.equal(commit?.kind, "host_exec");
    if (commit?.kind === "host_exec") assert.equal(commit.operation.kind, "git_local_commit");

    // `openspec_op(archive)` mutates, so the milestone gate that proves the
    // delivery must run after it and immediately before the sign-off.
    assert.ok(edge("simplify", "archive_spec"));
    assert.ok(edge("archive_spec", "final_gates"));
    assert.ok(edge("final_gates", "delivery_signoff"));
    assert.ok(edge("delivery_signoff", "commit_delivery"));
    assert.equal(graph.entryNodeId, "spec_review");
  });

  it("expresses the research RFC contract", () => {
    const graph = presetGraph("research-rfc.json");
    const nodes = new Map(graph.nodes.map((node) => [node.id, node]));

    const tracks = nodes.get("research_tracks");
    assert.equal(tracks?.kind, "fanout");
    if (tracks?.kind === "fanout") {
      assert.equal(tracks.workspaceMode, "repo_tree_readonly");
      assert.equal(tracks.joinPolicy, "collect");
      assert.equal(tracks.maxConcurrency, 2);
      assert.equal(tracks.child.profile, "researcher");
      assert.deepEqual(tracks.child.skills, ["research"]);
      assert.equal(tracks.child.heterogeneity?.heterogeneousSeats, true);
      assert.equal(tracks.items.kind, "static");
      if (tracks.items.kind === "static") assert.equal(tracks.items.entries.length, 2);
    }

    const synthesis = nodes.get("rfc_synthesis");
    assert.equal(synthesis?.kind, "agent");
    if (synthesis?.kind === "agent") {
      assert.equal(synthesis.profile, "planner");
      assert.equal(synthesis.workspaceMode, "repo_tree_readonly");
      assert.ok(synthesis.inputs.some((input) => input.source.kind === "node_output"));
    }

    const approval = nodes.get("rfc_approval");
    assert.equal(approval?.kind, "human_gate");
    if (approval?.kind === "human_gate") {
      assert.equal(approval.gateKind, "approval");
      assert.equal(approval.policy, "chat_or_ui");
    }
    assert.deepEqual(graph.nodes.filter((node) => node.kind === "host_exec"), []);
  });

  it("lists all five builtin presets through the store", async () => {
    const store = createPresetStore({ dataDir: tempDir("wh-preset-data-"), host: presetHost });
    const resolved = await store.listResolvedPresets();
    assert.deepEqual(resolved.map((preset) => preset.id), [
      "arena-interrogate", "openspec-delivery", "poteto-engineering", "research-rfc", "tdd-bugfix",
    ]);
    for (const preset of resolved) {
      assert.equal(preset.scope, "builtin");
      assert.deepEqual(preset.overriddenScopes, []);
      assert.match(preset.graphHash, /^[0-9a-f]{64}$/u);
      assert.ok(preset.description && preset.description.trim().length > 0, `${preset.id} needs a description`);
      for (const node of preset.graph.nodes) {
        assert.ok(node.description && node.description.trim().length > 0, `${preset.id}/${node.id} needs a description`);
      }
      assert.equal(validateGraphAgainstPolicy(preset.graph, DEFAULT_GLOBAL_POLICY).ok, true, preset.id);
    }
    const delivery = await store.getPreset("openspec-delivery");
    assert.equal(delivery?.sourcePath, "builtin:openspec-delivery");
    assert.equal((await store.getPreset("research-rfc"))?.title, "Research RFC");
    const poteto = await store.getPreset("poteto-engineering");
    assert.equal(poteto?.sourcePath, "builtin:poteto-engineering");
    assert.ok(poteto?.graph.nodes.some((n) => n.id === "architect_design"));
    assert.ok(poteto?.graph.nodes.some((n) => n.id === "polish_and_encode"));
  });
});

/* ---------------------------------------- full openspec-delivery run ----- */

const RUN_POLICY: GlobalPolicy = GlobalPolicySchema.parse({
  ...DEFAULT_GLOBAL_POLICY,
  gates: { fast: ["npm run lint"], milestone: ["npm test"] },
});

const PROFILES = [
  {
    id: "coder_fast", label: "Fast coder", skills: [],
    modelCascade: [
      { providerId: "pi", model: "deepseek-v4-flash" },
      { providerId: "antigravity-pro", model: "gemini-4-hydrogen" },
    ],
  },
  {
    id: "reviewer_strong", label: "Blind reviewer", skills: [],
    modelCascade: [
      { providerId: "pi", model: "deepseek-v4-flash" },
      { providerId: "antigravity-pro", model: "gemini-4-hydrogen" },
    ],
  },
  {
    id: "planner", label: "Wave planner", skills: [],
    modelCascade: [{ providerId: "antigravity-pro", model: "gemini-4-hydrogen" }],
  },
] as const;

type Dispatch = StepResult["dispatched"][number];

interface Harness {
  readonly test: TestPorts;
  readonly engine: WorkflowEngine;
  readonly runId: string;
  readonly repoPath: string;
  readonly dataDir: string;
}

async function bootDelivery(graph: WorkflowGraph): Promise<Harness> {
  const repoPath = tempDir("wh-openspec-repo-");
  const dataDir = tempDir("wh-openspec-data-");
  const test = createTestPorts(repoPath);
  const engine = createWorkflowEngine(test.ports);
  const runId = "run_sample0001";
  const now = test.clock.nowMs();
  const run: WorkflowRunRecord = {
    id: runId, projectId: "proj_sample0001", projectKey: "acme-app", hostId: "host_primary",
    environmentId: "env_checkout", environmentPath: repoPath,
    baseBranch: "bb/acme-app-demo", originThreadId: null, title: graph.title,
    presetId: "openspec-delivery", presetScope: "builtin", graphVersion: 1,
    graphHash: test.hash.sha256Hex(canonicalJsonStringify(graph)), graph, policy: RUN_POLICY,
    runInput: { task: "deliver the add-notifications change", changeId: "add-notifications" },
    status: "awaiting_graph_approval", baseSha: null, activeCheckpointSha: null,
    activeDurationMs: 0, activeSince: null, spentUsd: 0, approvedGraphHash: null,
    createdAt: now, updatedAt: now,
  };
  await test.store.putRun(run);
  for (const profile of PROFILES) await test.store.setConfig(`profile:${profile.id}`, profile);

  // The host really archives on disk through the M2-A module, so the delivery
  // proof covers the module and not a stub.
  test.host.openspecOp = async (input) =>
    executeOpenSpecOp(input, { hostDataDir: dataDir });

  await engine.approveGraph({ runId, graphHash: run.graphHash, callerVerifiedUi: true });
  await engine.startRun({ runId });
  return { test, engine, runId, repoPath, dataDir };
}

function lastDispatch(step: StepResult, nodeId: string): Dispatch {
  const matches = step.dispatched.filter((entry) => entry.nodeId === nodeId);
  const entry = matches[matches.length - 1];
  assert.ok(entry, `expected a dispatch of "${nodeId}", saw ${step.dispatched.map((d) => d.nodeId).join(", ")}`);
  return entry;
}

async function submit(harness: Harness, dispatch: Dispatch, output: unknown) {
  return harness.engine.submitNodeOutput({
    runId: harness.runId, nodeExecId: dispatch.nodeExecId,
    visitIndex: dispatch.visitIndex, attempt: dispatch.attempt,
    fence: dispatch.fence, output,
  });
}

async function runRecord(harness: Harness): Promise<WorkflowRunRecord> {
  const run = await harness.test.store.getRun(harness.runId);
  assert.ok(run);
  return run;
}

const WAVE_PLAN = {
  planKey: "notify-delivery",
  summary: "Four layers over disjoint scopes; the last layer runs in a worktree.",
  slices: [
    { sliceKey: "w1", title: "Layer 1 · port", dependsOn: [], workspaceMode: "scoped_inplace", profile: "coder_fast", allowedScope: ["src/w1/**"], verifyCommands: ["npm test"] },
    { sliceKey: "w2a", title: "Layer 2a · emitter", dependsOn: ["w1"], workspaceMode: "scoped_inplace", profile: "coder_fast", allowedScope: ["src/w2a/**"], verifyCommands: ["npm test"] },
    { sliceKey: "w2b", title: "Layer 2b · transport", dependsOn: ["w1"], workspaceMode: "scoped_inplace", profile: "coder_fast", allowedScope: ["src/w2b/**"], verifyCommands: ["npm test"] },
    { sliceKey: "w3", title: "Layer 3 · wiring", dependsOn: ["w2a", "w2b"], workspaceMode: "worktree", profile: "coder_fast", allowedScope: ["src/w3/**"], verifyCommands: ["npm test"] },
  ],
};

const ROUND_ONE_VERDICT = JSON.stringify({
  verdict: "fail",
  summary: "the emitter drops the last event",
  findings: [{
    findingKey: "fnd_dropped_event", severity: "P1", status: "open",
    title: "Emitter drops the last event", detail: "src/w2a/emitter.ts:42 stops one item early",
    file: "src/w2a/emitter.ts", line: 42, proof: "npm test src/w2a shows the last item missing",
  }],
  closures: [],
});

const ROUND_TWO_VERDICT = JSON.stringify({
  verdict: "pass",
  summary: "the root cause is gone",
  findings: [],
  closures: [{
    findingKey: "fnd_dropped_event",
    proof: "npm test src/w2a passes and emits all three events",
  }],
});

const CLEAN_VERDICT = JSON.stringify({
  verdict: "pass", summary: "no regression from this angle", findings: [], closures: [],
});

describe("kernel simulation · openspec-delivery", () => {
  it("expands waves, replans the twice-failed slice, re-reviews, and ships behind a UI sign-off", async () => {
    const harness = await bootDelivery(presetGraph("openspec-delivery.json"));
    const { engine, test } = harness;

    // A real external OpenSpec change: the checkout is never written into.
    const specRoot = openSpecRootFor(harness.repoPath, { hostDataDir: harness.dataDir });
    createChange({ root: specRoot, changeId: "add-notifications", title: "Add notifications" });
    updateFile({
      root: specRoot, changeId: "add-notifications", relativePath: "tasks.md",
      content: "# Tasks\n\n- [x] Add the notification port\n- [x] Wire the transport\n",
    });

    // The panel is round-aware: round one raises a P1, round two closes it with
    // proof while its sibling seat stays silent (no cross-seat veto).
    test.threads.inlineOutput = (request) => {
      if (!request.title.includes("Blind")) return undefined;
      const round = request.title.includes("re-review") ? 2 : 1;
      if (!request.title.includes("correctness")) return CLEAN_VERDICT;
      return round === 1 ? ROUND_ONE_VERDICT : ROUND_TWO_VERDICT;
    };

    // 1 · domain modelling, then the wave plan that patches the graph.
    const first = await engine.stepRun(harness.runId);
    await submit(harness, lastDispatch(first, "spec_review"), { domain: "notifications" });
    const planning = await engine.stepRun(harness.runId);
    await submit(harness, lastDispatch(planning, "plan_waves"), WAVE_PLAN);

    const expanded = await runRecord(harness);
    assert.equal(expanded.graphVersion, 2);
    assert.deepEqual(
      expanded.graph.nodes.map((node) => node.id).sort(),
      ["approve_plan", "archive_spec", "blind_review", "blind_review_again", "commit_delivery",
        "delivery_signoff", "final_gates", "merge_notify-delivery_l2", "milestone_gates", "plan_waves",
        "remediate", "remediation_loop", "reverify_gates", "simplify", "spec_review",
        "w1", "w2a", "w2b", "w3"].sort(),
    );
    // Slices are spliced AFTER approve_plan so the human reviews the expanded DAG before any slice runs.
    assert.deepEqual(
      expanded.graph.edges.filter((edge) => edge.from === "plan_waves").map((edge) => edge.to),
      ["approve_plan"],
    );
    assert.deepEqual(
      expanded.graph.edges.filter((edge) => edge.from === "approve_plan").map((edge) => edge.to),
      ["w1"],
    );

    // 2 · the plan gate is UI-only and blocks all slices until approved.
    const gated = await engine.stepRun(harness.runId);
    assert.equal(gated.status, "awaiting_human");
    assert.equal(gated.pendingGates[0]?.nodeId, "approve_plan");
    const notAClient = await engine.resolveGate({
      runId: harness.runId, nodeId: "approve_plan", decision: "approve", callerVerifiedUi: false,
    });
    assert.equal(notAClient.accepted, false);
    assert.equal(notAClient.code, "ui_only_requires_client");
    const planApproved = await engine.resolveGate({
      runId: harness.runId, nodeId: "approve_plan", decision: "approve", callerVerifiedUi: true,
    });
    assert.equal(planApproved.accepted, true);

    // 3 · wave layers 1 and 2, then a worktree slice that fails twice.
    const layer1 = await engine.stepRun(harness.runId);
    await submit(harness, lastDispatch(layer1, "w1"), { slice: "w1" });
    const layer2 = await engine.stepRun(harness.runId);
    await submit(harness, lastDispatch(layer2, "w2a"), { slice: "w2a" });
    await submit(harness, lastDispatch(layer2, "w2b"), { slice: "w2b" });

    test.host.state.failCreateWorktreeBranches.add("w3");
    const firstStrike = await engine.stepRun(harness.runId);
    assert.equal(lastDispatch(firstStrike, "w3").attempt, 0);
    assert.equal(firstStrike.status, "blocked");

    const replacementSlices = [
      { sliceKey: "w3a", title: "Layer 3a", allowedScope: ["src/w3a/**"], profile: "coder_fast", verifyCommands: ["npm test"] },
      { sliceKey: "w3b", title: "Layer 3b", allowedScope: ["src/w3b/**"], profile: "coder_fast", verifyCommands: ["npm test"] },
    ];
    await assert.rejects(
      engine.applySliceReplan({
        runId: harness.runId, failedNodeId: "w3",
        replan: { sliceKey: "w3", reason: "the worktree cannot be created", replacements: replacementSlices },
      }),
      (error: unknown) => error instanceof EngineError && error.code === "two_strikes_required",
    );

    await engine.retryNode({ runId: harness.runId, nodeId: "w3", reason: "retry after an infrastructure flake" });
    const secondStrike = await engine.stepRun(harness.runId);
    assert.equal(lastDispatch(secondStrike, "w3").attempt, 1);
    assert.equal(secondStrike.status, "blocked");

    const replanned = await engine.applySliceReplan({
      runId: harness.runId, failedNodeId: "w3",
      replan: { sliceKey: "w3", reason: "the worktree cannot be created twice", replacements: replacementSlices },
    });
    assert.equal(replanned.graphVersion, 3);
    assert.deepEqual([...replanned.addedNodeIds].sort(), ["w3a", "w3b"]);
    const patched = await runRecord(harness);
    assert.ok(patched.graph.edges.every((edge) => edge.from !== "w3" && edge.to !== "w3"));
    assert.deepEqual(
      patched.graph.edges.filter((edge) => edge.from === "w2a").map((edge) => edge.to).sort(),
      ["w3a", "w3b"],
    );

    test.host.state.failCreateWorktreeBranches.clear();
    const replacements = await engine.stepRun(harness.runId);
    await submit(harness, lastDispatch(replacements, "w3a"), { slice: "w3a" });
    await submit(harness, lastDispatch(replacements, "w3b"), { slice: "w3b" });
    const executions = await test.store.listNodeExecutions(harness.runId);
    assert.equal(executions.filter((record) => record.nodeId === "w1").length, 1, "upstream work never re-runs");

    // 4 · companion merge_worktree merges w3a/w3b, then milestone gates, blind panel, remediation.
    const reviewed = await engine.stepRun(harness.runId);
    lastDispatch(reviewed, "merge_notify-delivery_l2");
    lastDispatch(reviewed, "milestone_gates");
    lastDispatch(reviewed, "blind_review");
    const remediate = lastDispatch(reviewed, "remediate");
    assert.equal(remediate.visitIndex, 0);
    const afterRound1 = (await test.store.listArtifacts(harness.runId))
      .filter((artifact) => artifact.kind === "finding");
    assert.equal(afterRound1.length, 1);
    assert.equal(afterRound1[0]?.status, "open");

    const remediated = await submit(harness, remediate, { summary: "fixed the emitter bound, failing test first" });
    assert.equal(remediated.accepted, true);
    const reverified = await engine.stepRun(harness.runId);
    lastDispatch(reverified, "reverify_gates");
    lastDispatch(reverified, "blind_review_again");
    const afterRound2 = (await test.store.listArtifacts(harness.runId))
      .filter((artifact) => artifact.kind === "finding");
    assert.equal(afterRound2[0]?.status, "closed", "round two closed the finding with proof");
    assert.equal(
      (afterRound2[0]?.payload as { closedBy?: string } | undefined)?.closedBy,
      "correctness",
    );

    // 5 · subtract, archive, final gate, and the human sign-off.
    const simplify = lastDispatch(reverified, "simplify");
    await submit(harness, simplify, { summary: "deleted two dead helpers" });

    const archiving = await engine.stepRun(harness.runId);
    lastDispatch(archiving, "archive_spec");
    lastDispatch(archiving, "final_gates");
    assert.equal(existsSync(path.join(specRoot.changesDir, "add-notifications")), false);
    assert.equal(findArchivedChanges(specRoot, "add-notifications").length, 1);
    assert.equal(existsSync(path.join(harness.repoPath, "openspec")), false, "zero repo intrusion");
    assert.equal(archiving.status, "awaiting_human");
    assert.equal(archiving.pendingGates[0]?.gateKind, "delivery_signoff");

    const unsigned = await engine.resolveGate({
      runId: harness.runId, nodeId: "delivery_signoff", decision: "approve", callerVerifiedUi: false,
    });
    assert.equal(unsigned.accepted, false);
    assert.equal(unsigned.code, "ui_only_requires_client");
    const signed = await engine.resolveGate({
      runId: harness.runId, nodeId: "delivery_signoff", decision: "approve", callerVerifiedUi: true,
    });
    assert.equal(signed.accepted, true);

    const delivery = await engine.stepRun(harness.runId);
    lastDispatch(delivery, "commit_delivery");
    assert.deepEqual(test.host.state.commits, ["feat: deliver the approved OpenSpec change"]);
    assert.equal((await engine.stepRun(harness.runId)).status, "succeeded");
    assert.equal((await runRecord(harness)).graphVersion, 3);
  });
});
