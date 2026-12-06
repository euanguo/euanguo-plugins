import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

import { resolveThreadFeature } from "../components/feature-hub/hub-tab-ref.ts";
import { registerFeatureTools, type FeatureAgentPort } from "../lib/agent/tools-features.ts";
import { registerFeatureCockpitTools } from "../lib/agent/tools-features-cockpit.ts";
import { registerSpawnTool, type ThreadSpawnPort } from "../lib/agent/tools-spawn.ts";
import type { AgentToolRegistry } from "../lib/agent/toolkit.ts";
import type { SpawnThreadInput } from "../lib/agent/actions.ts";
import {
  buildDispatchBriefPrelude,
  EMPTY_BRIEF,
  EMPTY_DISPATCH_POLICY,
  readDispatchPolicyInput,
} from "../lib/domain/feature-meta.ts";
import {
  buildFeatureSpaceBoard,
  classifySpaceThreadStatus,
  resolveDefaultHubSection,
} from "../lib/domain/feature-space-board.ts";
import { buildFeatureView, rollupFeatureFamilies } from "../lib/domain/feature-view.ts";
import type { Feature, FeatureMember } from "../lib/domain/features.ts";
import type { WorkspacePullRequest } from "../lib/domain/pull-request.ts";
import { buildWorkspaceIndex } from "../lib/domain/workspace-index.ts";
import { createFeatureMetaStore } from "../lib/stores/feature-meta-store.ts";
import { createFeatureStore } from "../lib/stores/feature-store.ts";
import { HARBOR_MIGRATIONS } from "../server.ts";

function makeFeature(overrides: Partial<Feature> = {}): Feature {
  return {
    id: "feat_1",
    name: "Checkout Flow",
    slug: "checkout-flow",
    state: "active",
    position: 0,
    rootPath: "/Users/example/features/checkout-flow",
    hostId: "host_local",
    ...overrides,
  };
}

function makeMember(overrides: Partial<FeatureMember> = {}): FeatureMember {
  return {
    featureId: "feat_1",
    directory: "acme-web",
    path: "/Users/example/features/checkout-flow/acme-web",
    repository: "acme-web",
    repositoryPath: "/Users/example/repos/acme-web",
    branch: "feat/checkout-flow",
    hostId: "host_local",
    role: "worktree",
    ...overrides,
  };
}

function makeEnv(
  overrides: Partial<NonNullable<PluginSidebarThread["environment"]>> = {},
): NonNullable<PluginSidebarThread["environment"]> {
  return {
    id: "env_web",
    name: "acme-web",
    branchName: "feat/checkout-flow",
    isWorktree: true,
    providerId: null,
    workspaceDisplayKind: "unmanaged-worktree",
    path: "/Users/example/features/checkout-flow/acme-web",
    ...overrides,
  };
}

function makeThread(overrides: Partial<PluginSidebarThread> = {}): PluginSidebarThread {
  return {
    id: "thr_1",
    projectId: "proj_features",
    title: "Implement cart step",
    titleFallback: null,
    parentThreadId: null,
    sectionId: null,
    originKind: null,
    providerId: "claude-code",
    status: "idle",
    hasPendingInteraction: false,
    isPinned: false,
    isArchived: false,
    isHidden: false,
    isUnread: false,
    indicator: "none",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_100_000,
    latestAttentionAt: null,
    host: null,
    environment: makeEnv(),
    activity: {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
    },
    ...overrides,
  } as PluginSidebarThread;
}

describe("Feature Hub Space orchestration board domain", () => {
  it("resolves default landing tab: drafts -> decisions, active threads -> threads, empty -> overview", () => {
    assert.equal(resolveDefaultHubSection({ draftCount: 2, threadCount: 5 }), "decisions");
    assert.equal(resolveDefaultHubSection({ draftCount: 1, threadCount: 0 }), "decisions");
    assert.equal(resolveDefaultHubSection({ draftCount: 0, threadCount: 3 }), "threads");
    assert.equal(resolveDefaultHubSection({ draftCount: 0, threadCount: 0 }), "overview");
  });

  it("classifies Space thread statuses with strict priority", () => {
    assert.equal(
      classifySpaceThreadStatus(makeThread({ isArchived: true, status: "error" })),
      "settled",
    );
    assert.equal(classifySpaceThreadStatus(makeThread({ status: "error" }), true), "settled");
    assert.equal(
      classifySpaceThreadStatus(
        makeThread({ status: "error", hasPendingInteraction: true }),
      ),
      "failed",
    );
    assert.equal(
      classifySpaceThreadStatus(makeThread({ hasPendingInteraction: true, status: "active" })),
      "needs-you",
    );
    assert.equal(
      classifySpaceThreadStatus(
        makeThread({ status: "active", indicator: "runtime", isUnread: true }),
      ),
      "working",
    );
    assert.equal(classifySpaceThreadStatus(makeThread({ isUnread: true })), "unread");
    assert.equal(classifySpaceThreadStatus(makeThread()), "idle");
  });

  it("aggregates root, member, adopted, linked, and child threads into status/repo lanes and pulse", () => {
    const feature = makeFeature();
    const webMember = makeMember({
      directory: "acme-web",
      path: "/Users/example/features/checkout-flow/acme-web",
    });
    const apiMember = makeMember({
      directory: "acme-api",
      path: "/Users/example/features/checkout-flow/acme-api",
      repository: "acme-api",
      repositoryPath: "/Users/example/repos/acme-api",
    });

    const rootOrchestrator = makeThread({
      id: "thr_root",
      title: "Orchestrator",
      status: "idle",
      updatedAt: 1000,
      environment: makeEnv({
        id: "env_root",
        name: "checkout-flow",
        branchName: null,
        isWorktree: false,
        workspaceDisplayKind: "other",
        path: "/Users/example/features/checkout-flow",
      }),
    });
    const webNeedsYou = makeThread({
      id: "thr_web_q",
      title: "Web modal question",
      parentThreadId: "thr_root",
      hasPendingInteraction: true,
      updatedAt: 2000,
    });
    const apiFailed = makeThread({
      id: "thr_api_err",
      title: "API migration failure",
      status: "error",
      indicator: "unread-error",
      updatedAt: 3000,
      environment: makeEnv({
        id: "env_api",
        name: "acme-api",
        branchName: "feat/checkout-flow",
        path: "/Users/example/features/checkout-flow/acme-api",
      }),
    });
    const adoptedWorking = makeThread({
      id: "thr_adopted",
      title: "Adopted sdk worker",
      projectId: "proj_sdk",
      status: "active",
      indicator: "runtime",
      updatedAt: 2500,
      environment: makeEnv({
        id: "env_adopted",
        name: "acme-sdk",
        branchName: "feat/sdk",
        workspaceDisplayKind: "managed-worktree",
        path: "/Users/example/worktrees/acme-sdk-1",
      }),
    });
    const linkedExternal = makeThread({
      id: "thr_linked",
      title: "External docs update",
      projectId: "proj_docs",
      status: "idle",
      updatedAt: 1500,
      environment: makeEnv({
        id: "env_docs",
        name: "sample-docs",
        branchName: "main",
        isWorktree: false,
        workspaceDisplayKind: "other",
        path: "/Users/example/repos/sample-docs",
      }),
    });
    const linkedChild = makeThread({
      id: "thr_linked_child",
      title: "Docs link checker",
      projectId: "proj_docs",
      parentThreadId: "thr_linked",
      status: "active",
      indicator: "runtime",
      updatedAt: 1600,
      environment: linkedExternal.environment,
    });
    const settledMerged = makeThread({
      id: "thr_settled",
      title: "Completed PR thread",
      isArchived: true,
      updatedAt: 900,
      environment: makeEnv({
        id: "env_merged",
        name: "acme-web",
        branchName: "feat/checkout-flow",
        path: "/Users/example/features/checkout-flow/acme-web",
      }),
    });
    const unrelated = makeThread({
      id: "thr_other",
      title: "Unrelated maintenance",
      projectId: "proj_other",
      environment: makeEnv({
        id: "env_other",
        name: "other",
        branchName: "main",
        isWorktree: false,
        workspaceDisplayKind: "other",
        path: "/Users/example/repos/other",
      }),
    });

    const pullRequests = new Map<string, WorkspacePullRequest>([
      [
        "env_merged",
        {
          number: 42,
          title: "Checkout web changes",
          state: "merged",
          url: "https://github.com/example/acme-web/pull/42",
          attention: "none",
        },
      ],
    ]);

    const board = buildFeatureSpaceBoard({
      feature,
      members: [webMember, apiMember],
      adoptions: { env_adopted: "feat_1" },
      threadLinks: { thr_linked: "feat_1" },
      threads: [
        rootOrchestrator,
        webNeedsYou,
        apiFailed,
        adoptedWorking,
        linkedExternal,
        linkedChild,
        settledMerged,
        unrelated,
      ],
      projectNames: new Map([
        ["proj_sdk", "acme-sdk"],
        ["proj_docs", "sample-docs"],
      ]),
      workspacePullRequests: pullRequests,
      activeThreadId: "thr_api_err",
      grouping: "status",
    });

    assert.equal(board.counts.all, 6);
    assert.equal(board.counts.needsYou, 2);
    assert.equal(board.counts.working, 2);
    assert.equal(board.counts.ready, 2);
    assert.equal(board.counts.settled, 1);

    // Skips currently active thr_api_err and picks thr_web_q next.
    assert.equal(board.nextNeedsYouId, "thr_web_q");

    // Excluded unrelated thread; included linked external thread & its child.
    const allIds = new Set(board.allItems.map((item) => item.thread.id));
    assert.equal(allIds.has("thr_other"), false);
    assert.equal(allIds.has("thr_linked"), true);
    assert.equal(allIds.has("thr_linked_child"), true);
    assert.equal(board.allItems.find((i) => i.thread.id === "thr_linked")?.isLinked, true);

    // Delivery Matrix per-repo rollup
    assert.equal(board.activeCountByDirectory.get("acme-web")?.total, 1);
    assert.equal(board.activeCountByDirectory.get("acme-web")?.needsYou, 1);
    assert.equal(board.activeCountByDirectory.get("acme-api")?.total, 1);
    assert.equal(board.activeCountByDirectory.get("acme-api")?.needsYou, 1);

    // Delivery Pulse counts merged PR as shipped
    assert.equal(board.pulse.blocked, 2);
    assert.equal(board.pulse.working, 2);
    assert.equal(board.pulse.ready, 2);
    assert.equal(board.pulse.shipped, 1);

    // Repo grouping produces distinct lanes for Root, member dirs, Adopted, Linked
    const byRepo = buildFeatureSpaceBoard({
      feature,
      members: [webMember, apiMember],
      adoptions: { env_adopted: "feat_1" },
      threadLinks: { thr_linked: "feat_1" },
      threads: [rootOrchestrator, webNeedsYou, apiFailed, adoptedWorking, linkedExternal],
      grouping: "repo",
      directoryFilter: "acme-web",
    });
    assert.equal(byRepo.items.length, 1);
    assert.equal(byRepo.items[0]?.thread.id, "thr_web_q");
  });
});

describe("Feature dispatch policy, brief prelude, and SQLite persistence", () => {
  it("normalizes dispatch policies and builds bounded brief preludes from confirmed decisions only", () => {
    const clean = readDispatchPolicyInput({
      defaultProvider: "  codex  ",
      defaultModel: "  gpt-5 ",
      defaultReasoning: "",
      autoAttachBrief: false,
    });
    assert.deepEqual(clean, {
      defaultProvider: "codex",
      defaultModel: "gpt-5",
      defaultReasoning: null,
      autoAttachBrief: false,
    });

    assert.equal(
      buildDispatchBriefPrelude({
        featureName: "Empty",
        brief: EMPTY_BRIEF,
        decisions: [],
      }),
      null,
    );

    const prelude = buildDispatchBriefPrelude({
      featureName: "Checkout Flow",
      brief: {
        ...EMPTY_BRIEF,
        goal: "Support split payment tenders",
        acceptance: "All card + coupon flows pass E2E",
        nonGoals: "No legacy v1 refunds",
      },
      decisions: [
        {
          id: "dec_1",
          featureId: "feat_1",
          seq: 1,
          title: "Idempotency key format",
          choice: "UUIDv7 per checkout attempt",
          rationale: "Sortable",
          alternativesRejected: [],
          impact: "",
          status: "confirmed",
          supersedes: null,
          supersededBy: null,
          author: "human",
          threadId: null,
          createdAt: 1,
        },
        {
          id: "dec_2",
          featureId: "feat_1",
          seq: 2,
          title: "Unconfirmed draft",
          choice: "Should be omitted",
          rationale: "",
          alternativesRejected: [],
          impact: "",
          status: "draft",
          supersedes: null,
          supersededBy: null,
          author: "agent",
          threadId: null,
          createdAt: 3,
        },
      ],
    });
    assert.ok(prelude !== null);
    assert.match(prelude, /Support split payment tenders/u);
    assert.match(prelude, /Idempotency key format/u);
    assert.doesNotMatch(prelude, /Unconfirmed draft/u);
  });

  it("persists thread links and dispatch policies and cascades on feature removal", () => {
    const db = new Database(":memory:");
    try {
      for (const sql of HARBOR_MIGRATIONS) db.exec(sql);
      const store = createFeatureStore(db);
      const metaStore = createFeatureMetaStore(db);

      const f1 = store.create({
        id: "feat_a",
        name: "Alpha",
        slug: "alpha",
        rootPath: "/Users/example/features/alpha",
        hostId: "host_1",
      });
      const f2 = store.create({
        id: "feat_b",
        name: "Beta",
        slug: "beta",
        rootPath: "/Users/example/features/beta",
        hostId: "host_1",
      });

      assert.ok(f1 !== null);
      assert.ok(f2 !== null);

      assert.equal(store.linkThread("thr_ext_1", f1.id), true);
      assert.deepEqual(store.threadLinks(), { thr_ext_1: "feat_a" });

      // Re-linking replaces existing link cleanly.
      assert.equal(store.linkThread("thr_ext_1", f2.id), true);
      assert.deepEqual(store.threadLinks(), { thr_ext_1: "feat_b" });

      // Dispatch policy CRUD
      assert.deepEqual(metaStore.dispatchPolicy(f2.id), EMPTY_DISPATCH_POLICY);
      const saved = metaStore.setDispatchPolicy(f2.id, {
        defaultProvider: "claude-code",
        defaultModel: "claude-sonnet",
        defaultReasoning: "high",
        autoAttachBrief: true,
      });
      assert.equal(saved, true);
      assert.equal(metaStore.dispatchPolicy(f2.id).defaultProvider, "claude-code");
      assert.equal(metaStore.meta(f2.id).dispatchPolicy?.defaultModel, "claude-sonnet");
      assert.equal(metaStore.dispatchPolicies([f2.id])[f2.id]?.defaultReasoning, "high");

      // Cascade deletes on feature removal & meta delete
      store.remove(f2.id);
      metaStore.deleteForFeature(f2.id);
      assert.deepEqual(store.threadLinks(), {});
      assert.deepEqual(metaStore.dispatchPolicy(f2.id), EMPTY_DISPATCH_POLICY);
    } finally {
      db.close();
    }
  });
});

describe("Sidebar linked threads and Feature Hub target resolution", () => {
  it("resolves linked external threads in resolveThreadFeature and rolls them into FeatureView", () => {
    const active = makeFeature({ id: "feat_1", state: "active" });
    const archived = makeFeature({ id: "feat_arch", state: "archived" });

    assert.equal(
      resolveThreadFeature({
        threadId: "thr_ext",
        environmentId: "env_ext",
        environmentPath: "/Users/example/repos/sample-portal",
        features: [active, archived],
        adoptions: {},
        threadLinks: { thr_ext: "feat_1" },
      })?.id,
      "feat_1",
    );
    assert.equal(
      resolveThreadFeature({
        threadId: "thr_arch_link",
        environmentId: "env_ext",
        environmentPath: "/Users/example/repos/sample-portal",
        features: [active, archived],
        adoptions: {},
        threadLinks: { thr_arch_link: "feat_arch" },
      }),
      null,
    );

    const extThread = makeThread({
      id: "thr_ext",
      projectId: "proj_portal",
      hasPendingInteraction: true,
      environment: makeEnv({
        id: "env_ext",
        name: "sample-portal",
        branchName: "main",
        isWorktree: false,
        workspaceDisplayKind: "other",
        path: "/Users/example/repos/sample-portal",
      }),
    });
    const workspaceIndex = buildWorkspaceIndex({
      environments: {},
      projects: {},
      ownership: undefined,
      repos: [],
      unseenWorkspaces: undefined,
      features: [active],
      featureMembers: [],
      adoptions: {},
    });

    const view = buildFeatureView({
      families: [{ root: extThread, children: [] }],
      features: [active],
      members: [],
      workspaceIndex,
      threadLinks: { thr_ext: "feat_1" },
      showEmpty: true,
      searchQuery: "",
      projectNames: new Map([["proj_portal", "sample-portal"]]),
      now: 1_700_000_200_000,
    });
    assert.equal(view.features.length, 1);
    assert.equal(view.features[0]?.threadCount, 1);
    assert.equal(view.features[0]?.rollup.needsYou, 1);
    // External thread stays out of feature tree's physical root/member workspaces.
    assert.equal(view.features[0]?.rootFamilies.length, 0);
    assert.equal(view.features[0]?.workspaces.length, 0);

    const summaryRollup = rollupFeatureFamilies({
      families: [{ root: extThread, children: [] }],
      features: [active],
      workspaceIndex,
      threadLinks: { thr_ext: "feat_1" },
      now: 1_700_000_200_000,
    });
    assert.equal(summaryRollup.needsYou, 1);
  });
});

describe("Agent tools Space orchestration integration", () => {
  function collectTools() {
    const tools = new Map<
      string,
      { execute: (params: Record<string, unknown>, ctx: { threadId: string }) => Promise<string> }
    >();
    const registry: AgentToolRegistry = {
      tools: [],
      tier: () => "full",
      enabledToolNames: () => [],
      isEnabled: () => true,
      register(spec) {
        tools.set(spec.name, {
          execute: (params, ctx) =>
            spec.execute(spec.parameters.parse(params) as never, ctx as never),
        });
      },
    };
    const runTool = async (
      name: string,
      params: Record<string, unknown>,
      ctx: { threadId: string },
    ): Promise<string> => {
      const tool = tools.get(name);
      assert.ok(tool !== undefined, `missing tool ${name}`);
      return tool.execute(params, ctx);
    };
    return { runTool, registry };
  }

  it("exposes fleet threads and dispatch defaults in harbor_feature_brief and supports link/unlink", async () => {
    const feature = makeFeature();
    const linkedCalls: string[] = [];
    const port: FeatureAgentPort = {
      locate: () => null,
      features: () => [feature],
      membersOf: () => [makeMember()],
      refLinks: () => [],
      threadPath: async () => null,
      threadEnvironmentId: async () => null,
      projects: async () => [],
      refresh: async () => {},
      create: async () => {
        throw new Error("unused");
      },
      addRepositories: async () => [],
      rename: async () => true,
      renameMemberBranch: async () => ({ ok: true, reason: null }),
      upgradeReferenceRepo: async () => {
        throw new Error("unused");
      },
      reopen: async () => {},
      adopt: async () => true,
      deleteFeature: async () => ({ removedWorktrees: 0, leftovers: [], removedFolder: false }),
      removeRepository: async () => ({ removed: true }),
      meta: () => ({
        featureId: feature.id,
        brief: { ...EMPTY_BRIEF, goal: "Ship checkout" },
        refs: [],
        decisions: [],
        dispatchPolicy: {
          defaultProvider: "codex",
          defaultModel: "gpt-5",
          defaultReasoning: "high",
          autoAttachBrief: true,
          updatedAt: 100,
        },
      }),
      setBrief: async () => EMPTY_BRIEF,
      addDecision: async () => {
        throw new Error("unused");
      },
      addRef: async () => {
        throw new Error("unused");
      },
      park: async () => feature,
      unpark: async () => feature,
      promote: async () => {
        throw new Error("unused");
      },
      addReferenceRepo: async () => {
        throw new Error("unused");
      },
      getFeatureGitStatus: async () => {
        throw new Error("unused");
      },
      linkedFeatureOfThread: (threadId) =>
        threadId === "thr_ext" ? { featureId: feature.id, name: feature.name } : null,
      listFeatureThreads: async () => [
        {
          id: "thr_web_1",
          title: "Build checkout form",
          status: "needs-you",
          location: "acme-web",
          origin: "member",
          parentThreadId: "thr_root",
        },
      ],
      linkThread: async (fid, tid) => {
        linkedCalls.push(`link:${fid}:${tid}`);
        return true;
      },
      unlinkThread: async (tid) => {
        linkedCalls.push(`unlink:${tid}`);
        return true;
      },
    };

    const { runTool, registry } = collectTools();
    registerFeatureTools(registry, port);
    registerFeatureCockpitTools(registry, port);

    const briefOutput = await runTool("harbor_feature_brief", {}, { threadId: "thr_ext" });
    assert.match(briefOutput, /Dispatch defaults: provider=codex, model=gpt-5, reasoning=high/u);
    assert.match(briefOutput, /Active threads \(1\)/u);
    assert.match(briefOutput, /thr_web_1 \[needs-you, acme-web\]/u);

    const linkOutput = await runTool(
      "harbor_feature_lifecycle",
      { action: "link_thread", feature_id: "feat_1" },
      { threadId: "thr_caller" },
    );
    assert.match(linkOutput, /Linked thread thr_caller/u);

    const unlinkOutput = await runTool(
      "harbor_feature_lifecycle",
      { action: "unlink_thread", thread_id: "thr_caller" },
      { threadId: "thr_other" },
    );
    assert.match(unlinkOutput, /Unlinked thread thr_caller/u);
    assert.deepEqual(linkedCalls, ["link:feat_1:thr_caller", "unlink:thr_caller"]);
  });

  it("inherits feature dispatch defaults and attaches brief prelude in harbor_thread_spawn", async () => {
    const feature = makeFeature();
    const member = makeMember();
    const spawnedCalls: SpawnThreadInput[] = [];

    const spawnPort: ThreadSpawnPort = {
      locate: () => null,
      locateFeatureById: (id) => (id === feature.id ? { feature, members: [member] } : null),
      featureDispatchContext: () => ({
        policy: {
          defaultProvider: "claude-code",
          defaultModel: "claude-sonnet",
          defaultReasoning: "high",
          autoAttachBrief: true,
          updatedAt: 10,
        },
        briefPrelude: "[Feature Context: Checkout Flow]\nGoal: Ship checkout",
      }),
      threadPath: async () => null,
      environment: async () => null,
      homeProject: async () => "proj_features",
      resolveProject: async () => null,
      spawn: async (input) => {
        spawnedCalls.push(input);
        return "thr_spawned_1";
      },
    };

    const { runTool, registry } = collectTools();
    registerSpawnTool(registry, spawnPort);

    await runTool(
      "harbor_thread_spawn",
      {
        feature_id: "feat_1",
        folder: "acme-web",
        prompt: "Add checkout validation tests",
      },
      { threadId: "thr_orchestrator" },
    );
    assert.equal(spawnedCalls.length, 1);
    assert.equal(spawnedCalls[0]?.providerId, "claude-code");
    assert.equal(spawnedCalls[0]?.model, "claude-sonnet");
    assert.equal(spawnedCalls[0]?.reasoningLevel, "high");
    assert.match(spawnedCalls[0]?.prompt ?? "", /^\[Feature Context: Checkout Flow\]/u);
    assert.match(spawnedCalls[0]?.prompt ?? "", /Add checkout validation tests$/u);

    // Explicit overrides and include_brief: false win over defaults.
    await runTool(
      "harbor_thread_spawn",
      {
        feature_id: "feat_1",
        folder: "acme-web",
        prompt: "Quick lint fix",
        provider_id: "codex",
        model: "gpt-5-mini",
        reasoning_level: "low",
        include_brief: false,
      },
      { threadId: "thr_orchestrator" },
    );
    assert.equal(spawnedCalls.length, 2);
    assert.equal(spawnedCalls[1]?.providerId, "codex");
    assert.equal(spawnedCalls[1]?.model, "gpt-5-mini");
    assert.equal(spawnedCalls[1]?.reasoningLevel, "low");
    assert.equal(spawnedCalls[1]?.prompt, "Quick lint fix");
  });
});
