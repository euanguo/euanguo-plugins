import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

import {
  resolveHubSection,
  resolveThreadFeature,
  FEATURE_HUB_TAB_REF,
} from "../components/feature-hub/hub-tab-ref.ts";
import { registerFeatureCockpitTools } from "../lib/agent/tools-features-cockpit.ts";
import {
  registerFeatureTools,
  type FeatureAgentPort,
} from "../lib/agent/tools-features.ts";
import { registerSpawnTool, type ThreadSpawnPort } from "../lib/agent/tools-spawn.ts";
import { createAgentToolRegistry } from "../lib/agent/toolkit.ts";
import { wireAgentTools } from "../lib/agent/wire.ts";
import {
  resolveDefaultHubSection,
  resolveThreadFeatureMembership,
} from "../lib/domain/feature-membership.ts";
import {
  EMPTY_BRIEF,
  EMPTY_DISPATCH_POLICY,
  buildDispatchBriefPrelude,
  readDispatchPolicyInput,
} from "../lib/domain/feature-meta.ts";
import {
  buildFeatureThreadBoard,
  classifyFeatureThreadStatus,
} from "../lib/domain/feature-thread-board.ts";
import { buildFeatureView } from "../lib/domain/feature-view.ts";
import type { Feature, FeatureMember } from "../lib/domain/features.ts";
import { threadFamilies } from "../lib/domain/inbox.ts";
import { buildWorkspaceIndex } from "../lib/domain/workspace-index.ts";
import {
  createFeatureDispatchStore,
} from "../lib/stores/feature-dispatch-store.ts";
import { createFeatureMetaStore } from "../lib/stores/feature-meta-store.ts";
import {
  ALL_FEATURE_MIGRATIONS,
  createFeatureRepository,
} from "../lib/stores/feature-repository.ts";
import { createFeatureStore } from "../lib/stores/feature-store.ts";
import { createFeatureParkController } from "../server/feature/park.ts";

function makeFeature(overrides: Partial<Feature> = {}): Feature {
  return {
    id: "f_hub",
    name: "Checkout Sync",
    slug: "checkout-sync",
    state: "active",
    position: 0,
    rootPath: "/Users/example/.bb/harbor-features/checkout-sync",
    hostId: "host_1",
    ...overrides,
  };
}

function makeMember(overrides: Partial<FeatureMember> = {}): FeatureMember {
  return {
    featureId: "f_hub",
    directory: "acme-web",
    path: "/Users/example/.bb/harbor-features/checkout-sync/acme-web",
    repository: "acme-web",
    repositoryPath: "/Users/example/work/acme-web",
    branch: "feat/checkout-sync",
    hostId: "host_1",
    role: "worktree",
    ...overrides,
  };
}

function makeThread(
  overrides: Partial<PluginSidebarThread> & {
    readonly envId?: string | null;
    readonly envPath?: string | null;
    readonly branchName?: string | null;
  } = {},
): PluginSidebarThread {
  const { envId = "env_1", envPath = null, branchName = null, ...rest } = overrides;
  return {
    id: "thr_1",
    projectId: "proj_1",
    title: "Implement cart sync",
    titleFallback: "Implement cart sync",
    status: "idle",
    indicator: null,
    hasPendingInteraction: false,
    isUnread: false,
    isPinned: false,
    isArchived: false,
    isHidden: false,
    parentThreadId: null,
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0 },
    createdAt: 1_000,
    updatedAt: 2_000,
    environment:
      envId === null
        ? null
        : {
            id: envId,
            name: "main",
            path: envPath,
            branchName,
            hostId: "host_1",
            kind: "local",
          },
    ...rest,
  } as PluginSidebarThread;
}

describe("Feature Hub canonical membership & 3-tab routing", () => {
  it("resolves 4-tier membership precedence: member path > root path > adopted > linked", () => {
    const f1 = makeFeature({ id: "f_one", slug: "one", rootPath: "/f/one" });
    const f2 = makeFeature({ id: "f_two", slug: "two", rootPath: "/f/two" });
    const m1 = makeMember({
      featureId: "f_one",
      directory: "acme-web",
      path: "/f/one/acme-web",
    });

    const memberMatch = resolveThreadFeatureMembership({
      threadId: "t_1",
      environmentId: "env_adopted",
      environmentPath: "/f/one/acme-web/packages/ui",
      features: [f1, f2],
      members: [m1],
      adoptions: { env_adopted: "f_two" },
      threadLinks: { t_1: "f_two" },
    });
    assert.equal(memberMatch?.feature.id, "f_one");
    assert.equal(memberMatch?.origin, "member");
    assert.equal(memberMatch?.directory, "acme-web");

    const adoptedMatch = resolveThreadFeatureMembership({
      threadId: "t_2",
      environmentId: "env_adopted",
      environmentPath: "/Users/example/work/other",
      features: [f1, f2],
      members: [m1],
      adoptions: { env_adopted: "f_two" },
      threadLinks: { t_2: "f_one" },
    });
    assert.equal(adoptedMatch?.feature.id, "f_two");
    assert.equal(adoptedMatch?.origin, "adopted");

    const linkedMatch = resolveThreadFeatureMembership({
      threadId: "t_3",
      environmentId: "env_ext",
      environmentPath: "/Users/example/work/other",
      features: [f1, f2],
      members: [m1],
      adoptions: {},
      threadLinks: { t_3: "f_one" },
    });
    assert.equal(linkedMatch?.feature.id, "f_one");
    assert.equal(linkedMatch?.origin, "linked");
    assert.equal(linkedMatch?.isLinked, true);
  });

  it("prioritizes urgent threads over draft decisions when picking the default 3-tab landing section", () => {
    assert.equal(
      resolveDefaultHubSection({ needsYouCount: 2, draftCount: 3, threadCount: 4 }),
      "threads",
    );
    assert.equal(
      resolveDefaultHubSection({ needsYouCount: 0, draftCount: 2, threadCount: 4 }),
      "brief",
    );
    assert.equal(
      resolveDefaultHubSection({ needsYouCount: 0, draftCount: 0, threadCount: 0 }),
      "threads",
    );
    assert.equal(resolveHubSection("overview"), "brief");
    assert.equal(resolveHubSection("decisions"), "brief");
    assert.equal(resolveHubSection("changes"), "delivery");
    assert.equal(resolveHubSection("repos"), "delivery");
    assert.equal(FEATURE_HUB_TAB_REF.experimental_target.validate({ directory: null }), true);
    assert.equal(
      FEATURE_HUB_TAB_REF.experimental_target.validate({ section: "delivery", directory: "acme-web" }),
      true,
    );
    assert.equal(
      resolveThreadFeature({
        threadId: "t_ext",
        environmentId: "env_ext",
        environmentPath: "/Users/example/work/other",
        features: [makeFeature()],
        adoptions: {},
        threadLinks: { t_ext: "f_hub" },
      })?.id,
      "f_hub",
    );
  });
});

describe("Feature Hub Threads board domain", () => {
  it("classifies thread statuses deterministically", () => {
    assert.equal(
      classifyFeatureThreadStatus(makeThread({ isArchived: true, status: "error" })),
      "settled",
    );
    assert.equal(classifyFeatureThreadStatus(makeThread({ status: "error" }), true), "settled");
    assert.equal(classifyFeatureThreadStatus(makeThread({ status: "error" })), "failed");
    assert.equal(
      classifyFeatureThreadStatus(makeThread({ hasPendingInteraction: true, status: "active" })),
      "needs-you",
    );
    assert.equal(classifyFeatureThreadStatus(makeThread({ indicator: "runtime" })), "working");
    assert.equal(classifyFeatureThreadStatus(makeThread({ isUnread: true })), "unread");
    assert.equal(classifyFeatureThreadStatus(makeThread()), "idle");
  });

  it("strictly excludes settled threads under 'active' filter in BOTH status and repo groupings", () => {
    const feature = makeFeature();
    const member = makeMember();
    const activeThread = makeThread({
      id: "thr_live",
      envId: "env_web",
      envPath: member.path,
      status: "idle",
      updatedAt: 5_000,
    });
    const settledThread = makeThread({
      id: "thr_done",
      envId: "env_web",
      envPath: member.path,
      isArchived: true,
      updatedAt: 4_000,
    });

    const statusBoard = buildFeatureThreadBoard({
      feature,
      members: [member],
      adoptions: {},
      threads: [activeThread, settledThread],
      filter: "active",
      grouping: "status",
    });
    assert.equal(statusBoard.counts.active, 1);
    assert.equal(statusBoard.counts.settled, 1);
    assert.deepEqual(
      statusBoard.items.map((item) => item.thread.id),
      ["thr_live"],
    );
    assert.equal(
      statusBoard.lanes.some((lane) => lane.id === "status:settled"),
      false,
    );

    const repoBoard = buildFeatureThreadBoard({
      feature,
      members: [member],
      adoptions: {},
      threads: [activeThread, settledThread],
      filter: "active",
      grouping: "repo",
    });
    assert.deepEqual(
      repoBoard.items.map((item) => item.thread.id),
      ["thr_live"],
    );

    const settledView = buildFeatureThreadBoard({
      feature,
      members: [member],
      adoptions: {},
      threads: [activeThread, settledThread],
      filter: "settled",
      grouping: "status",
    });
    assert.deepEqual(
      settledView.items.map((item) => item.thread.id),
      ["thr_done"],
    );
  });

  it("exposes Linked Workspaces truthfully for Delivery instead of stamping workspace diff onto thread cards", () => {
    const feature = makeFeature();
    const member = makeMember();
    const linked1 = makeThread({
      id: "thr_l1",
      projectId: "proj_ext",
      envId: "env_ext_main",
      envPath: "/Users/example/work/sample-portal",
      branchName: "main",
      hasPendingInteraction: true,
      updatedAt: 9_000,
    });
    const linked2 = makeThread({
      id: "thr_l2",
      projectId: "proj_ext",
      envId: "env_ext_main",
      envPath: "/Users/example/work/sample-portal",
      branchName: "main",
      updatedAt: 8_000,
    });
    const childOfLinked = makeThread({
      id: "thr_l1_child",
      projectId: "proj_ext",
      envId: "env_other",
      parentThreadId: "thr_l1",
      status: "active",
      updatedAt: 7_000,
    });

    const board = buildFeatureThreadBoard({
      feature,
      members: [member],
      adoptions: {},
      threadLinks: { thr_l1: feature.id, thr_l2: feature.id },
      threads: [linked1, linked2, childOfLinked],
      projectNames: new Map([["proj_ext", "sample-portal"]]),
      workspaceChanges: new Map([["env_ext_main", { insertions: 42, deletions: 7 }]]),
      filter: "active",
      grouping: "repo",
      activeThreadId: "thr_l1",
    });

    assert.equal(board.counts.active, 3);
    assert.equal(board.counts.needsYou, 1);
    assert.equal(board.nextNeedsYouId, "thr_l1");
    const firstCard = board.items[0];
    assert.ok(firstCard);
    assert.equal("changes" in firstCard, false);

    assert.equal(board.linkedWorkspaces.length, 2);
    const mainWs = board.linkedWorkspaces.find((w) => w.environmentId === "env_ext_main");
    assert.ok(mainWs);
    assert.equal(mainWs.projectName, "sample-portal");
    assert.equal(mainWs.threadCount, 2);
    assert.equal(mainWs.needsYouCount, 1);
    assert.deepEqual(mainWs.changes, { insertions: 42, deletions: 7 });
  });
});

describe("FeatureStore, FeatureDispatchStore & FeatureRepository separation", () => {
  function openDb() {
    const db = new Database(":memory:");
    for (const sql of ALL_FEATURE_MIGRATIONS) db.exec(sql);
    return db;
  }

  it("supports named-object linkThread/adopt and separates dispatchPolicy from FeatureMeta", () => {
    const db = openDb();
    try {
      const store = createFeatureStore(db);
      const metaStore = createFeatureMetaStore(db);
      const dispatchStore = createFeatureDispatchStore(db);
      const repository = createFeatureRepository(db, metaStore, undefined, store, dispatchStore);

      const f1 = store.create({
        id: "f_one",
        name: "Alpha",
        slug: "alpha",
        rootPath: "/f/alpha",
        hostId: "host_1",
      });
      const f2 = store.create({
        id: "f_two",
        name: "Beta",
        slug: "beta",
        rootPath: "/f/beta",
        hostId: "host_1",
      });
      assert.ok(f1 && f2);

      assert.equal(store.linkThread({ featureId: f1.id, threadId: "thr_ext_1" }), true);
      assert.deepEqual(store.threadLinks(), { thr_ext_1: f1.id });
      assert.equal(
        store.linkThread({ featureId: f2.id, threadId: "thr_ext_1", linkedBy: "agent" }),
        true,
      );
      assert.deepEqual(store.threadLinks(), { thr_ext_1: f2.id });
      assert.equal(store.unlinkThread("thr_ext_1"), true);
      assert.deepEqual(store.threadLinks(), {});

      assert.deepEqual(dispatchStore.get(f1.id), EMPTY_DISPATCH_POLICY);
      assert.equal(
        dispatchStore.set(
          f1.id,
          readDispatchPolicyInput({
            defaultProvider: "codex",
            defaultModel: "gpt-5",
            defaultReasoning: "high",
            autoAttachBrief: false,
          }),
        ),
        true,
      );
      const saved = dispatchStore.get(f1.id);
      assert.equal(saved.defaultProvider, "codex");
      assert.equal(saved.defaultModel, "gpt-5");
      assert.equal(saved.defaultReasoning, "high");
      assert.equal(saved.autoAttachBrief, false);
      assert.equal("dispatchPolicy" in metaStore.meta(f1.id), false);

      assert.equal(repository.remove(f1.id), true);
      assert.deepEqual(dispatchStore.get(f1.id), EMPTY_DISPATCH_POLICY);
    } finally {
      db.close();
    }
  });

  it("builds a bounded dispatch brief prelude", () => {
    assert.equal(
      buildDispatchBriefPrelude({ featureName: "Empty", brief: EMPTY_BRIEF, decisions: [] }),
      null,
    );
    const prelude = buildDispatchBriefPrelude({
      featureName: "Checkout Sync",
      brief: {
        ...EMPTY_BRIEF,
        goal: "Keep cart prices synchronized across web and API.",
        acceptance: "End-to-end checkout tests pass.",
      },
      decisions: [
        {
          id: "d_1",
          featureId: "f_hub",
          seq: 1,
          title: "Currency format",
          choice: "Store integer minor units",
          rationale: "Avoid float drift",
          alternativesRejected: [],
          impact: "",
          status: "confirmed",
          author: "human",
          threadId: null,
          supersedes: null,
          supersededBy: null,
          createdAt: 1,
        },
      ],
    });
    assert.ok(prelude?.includes("[Feature: Checkout Sync]"));
    assert.ok(prelude?.includes("Goal: Keep cart prices synchronized"));
    assert.ok(prelude?.includes("#1 Currency format: Store integer minor units"));
  });
});

describe("Agent gating, unified spawn, sidebar activity sort & parked auto-wake", () => {
  it("gates insideFeature tools/instructions on linked threads and adopted worktrees via locateForThread", () => {
    let configureHandler: ((ctx: never) => { tools: string[]; skills: string[]; instructions?: string }) | null = null;
    const f = makeFeature();
    const bb = {
      agents: {
        registerTool() {},
        configure(fn: typeof configureHandler) {
          configureHandler = fn;
        },
        contributeInstructions() {},
      },
    } as never;

    wireAgentTools({
      bb,
      getTier: () => "full",
      deps: {
        index: () => null,
        refreshIndex: async () => null,
        actions: {} as never,
      },
      features: {
        locate: () => null,
        locateForThread: ({ threadId }: { readonly threadId?: string | null }) =>
          threadId === "thr_linked"
            ? { feature: f, members: [], inRoot: false, origin: "linked" }
            : null,
      } as never,
      spawn: {} as never,
    });

    assert.ok(configureHandler);
    const result = (configureHandler as (ctx: unknown) => {
      tools: string[];
      skills: string[];
      instructions?: string;
    })({
      thread: { id: "thr_linked" },
      project: { name: "sample-portal" },
      environment: { id: "env_ext", path: "/Users/example/work/sample-portal" },
    });
    assert.ok(result.tools.includes("harbor_feature_brief"));
    assert.ok(result.tools.includes("harbor_feature_git_status"));
    assert.deepEqual(result.skills, ["feature-workspaces"]);
    assert.ok(result.instructions?.includes("This thread is linked to feature"));
  });

  it("validates harbor_feature_meta(link), forwards base_branch, and delegates harbor_thread_spawn", async () => {
    const dispatched: unknown[] = [];
    const addedRepos: unknown[] = [];
    const linkedCalls: unknown[] = [];

    const registrations: {
      name: string;
      execute: (params: unknown, context: { threadId: string; projectId: string }) => Promise<string>;
    }[] = [];
    const registry = createAgentToolRegistry({
      bb: {
        agents: {
          registerTool(reg: (typeof registrations)[number]) {
            registrations.push(reg);
          },
        },
      } as never,
      getTier: () => "full",
    });

    const f = makeFeature();
    const port: FeatureAgentPort = {
      locate: () => ({ feature: f, members: [], inRoot: true }),
      locateForThread: () => ({ feature: f, members: [], inRoot: true, origin: "root" }),
      features: () => [f],
      membersOf: () => [],
      refLinks: () => [],
      threadPath: async () => f.rootPath,
      threadEnvironmentId: async () => "env_root",
      projects: async () => [{ id: "proj_web", name: "acme-web" }],
      refresh: async () => undefined,
      create: async () => ({ feature: f, repositories: [] }),
      addRepositories: async (input) => {
        addedRepos.push(input);
        return [
          {
            repository: "acme-web",
            outcome: "created",
            path: `${f.rootPath}/acme-web`,
            branch: "feat/checkout-sync",
            setup: [],
            reason: null,
          },
        ];
      },
      rename: async () => true,
      renameMemberBranch: async () => ({ ok: true, reason: null }),
      upgradeReferenceRepo: async () => ({
        repository: "acme-web",
        outcome: "created",
        path: `${f.rootPath}/acme-web`,
        branch: "feat/checkout-sync",
        setup: [],
        reason: null,
      }),
      reopen: async () => undefined,
      adopt: async () => true,
      deleteFeature: async () => ({ removedWorktrees: 0, leftovers: [], removedFolder: true }),
      removeRepository: async () => ({ removed: true }),
      meta: () => ({ brief: EMPTY_BRIEF, refs: [], decisions: [] }),
      dispatchPolicy: () => ({
        defaultProvider: "codex",
        defaultModel: "gpt-5",
        defaultReasoning: "high",
        autoAttachBrief: true,
        updatedAt: 1,
      }),
      setBrief: async () => EMPTY_BRIEF,
      addDecision: async () => {
        throw new Error("unused");
      },
      addRef: async () => {
        throw new Error("should not be called for title-only");
      },
      park: async () => f,
      unpark: async () => f,
      promote: async () => ({ feature: f, adoptedEnvironmentId: "env_1", repositories: [] }),
      addReferenceRepo: async () => ({
        repository: "acme-web",
        outcome: "created",
        path: `${f.rootPath}/acme-web`,
        branch: null,
        setup: [],
        reason: null,
      }),
      getFeatureGitStatus: async () => ({
        featureId: f.id,
        additions: 0,
        deletions: 0,
        dirtyRepoCount: 0,
        behindRepoCount: 0,
        unpushedRepoCount: 0,
        repos: [],
      }),
      linkThread: async (input) => {
        linkedCalls.push(input);
        return true;
      },
      unlinkThread: async () => true,
    };

    const spawnPort: ThreadSpawnPort = {
      locate: port.locate,
      locateForThread: port.locateForThread,
      dispatchFeatureThread: async (args) => {
        dispatched.push(args);
        return { threadId: "thr_new", targetPath: `${f.rootPath}/acme-web` };
      },
      threadPath: port.threadPath,
      threadEnvironmentId: port.threadEnvironmentId,
      environment: async () => null,
      homeProject: async () => "proj_features",
      resolveProject: async () => ({ id: "proj_override", name: "custom" }),
      spawn: async () => "should_not_be_called",
    };

    registerFeatureTools(registry, port);
    registerFeatureCockpitTools(registry, port);
    registerSpawnTool(registry, spawnPort);

    const toolOf = (name: string) => {
      const found = registrations.find((t) => t.name === name);
      assert.ok(found, `${name} registered`);
      return found;
    };
    const ctx = { threadId: "thr_cur", projectId: "proj_1" };

    const metaTool = toolOf("harbor_feature_meta");
    const titleOnlyRes = await metaTool.execute(
      { action: "link", title: "No URL or ticket id" },
      ctx,
    );
    assert.ok(String(titleOnlyRes).includes("Provide url or ref_id"));

    const briefTool = toolOf("harbor_feature_brief");
    const briefRes = await briefTool.execute({}, ctx);
    assert.ok(String(briefRes).includes("Dispatch defaults: provider=codex, model=gpt-5, reasoning=high"));

    const reposTool = toolOf("harbor_feature_repos");
    await reposTool.execute(
      { action: "add", repositories: ["acme-web"], base_branch: "release/v2" },
      ctx,
    );
    assert.deepEqual((addedRepos[0] as { baseBranch?: string }).baseBranch, "release/v2");

    const lifeTool = toolOf("harbor_feature_lifecycle");
    await lifeTool.execute(
      { action: "link_thread", feature_id: f.id, thread_id: "thr_ext" },
      ctx,
    );
    assert.deepEqual(linkedCalls[0], { featureId: f.id, threadId: "thr_ext" });

    const spawnTool = toolOf("harbor_thread_spawn");
    const spawnRes = await spawnTool.execute(
      {
        prompt: "Add unit tests",
        folder: "acme-web",
        project: "custom",
        include_brief: false,
      },
      ctx,
    );
    assert.ok(String(spawnRes).includes("Started thr_new"));
    assert.deepEqual(dispatched[0], {
      featureId: f.id,
      directory: "acme-web",
      prompt: "Add unit tests",
      title: null,
      parentThreadId: "thr_cur",
      providerId: null,
      model: null,
      reasoningLevel: null,
      attachBrief: false,
      projectIdOverride: "proj_override",
    });
  });

  it("includes linked thread activity in sidebar feature sorting and linkedCount", () => {
    const fOlder = makeFeature({ id: "f_older", name: "Older", slug: "older", position: 0 });
    const fLinked = makeFeature({ id: "f_linked", name: "Linked", slug: "linked", position: 1 });
    const tLinked = makeThread({
      id: "thr_linked_recent",
      projectId: "proj_ext",
      envId: "env_ext",
      updatedAt: 50_000,
    });
    const emptyIndex = buildWorkspaceIndex({ environments: {}, projects: {} });
    const view = buildFeatureView({
      families: threadFamilies([tLinked], () => "env_ext"),
      features: [fOlder, fLinked],
      members: [],
      workspaceIndex: emptyIndex,
      threadLinks: { thr_linked_recent: "f_linked" },
      sort: "activity",
      projectNames: new Map([["proj_ext", "sample-portal"]]),
      showEmpty: true,
      searchQuery: "",
      now: 60_000,
    });
    assert.equal(view.features[0]?.feature.id, "f_linked");
    assert.equal(view.features[0]?.linkedCount, 1);
    assert.equal(view.features[0]?.latestLinkedActivityAt, 50_000);
  });

  it("auto-wakes a parked feature when an externally linked thread has activity", async () => {
    const db = new Database(":memory:");
    for (const sql of ALL_FEATURE_MIGRATIONS) db.exec(sql);
    try {
      const store = createFeatureStore(db);
      const feature = store.create({
        id: "f_parked",
        name: "Parked One",
        slug: "parked-one",
        rootPath: "/f/parked-one",
        hostId: "host_1",
      });
      assert.ok(feature);
      store.park(feature.id, { reason: "waiting-qa", wakeOnActivity: true });
      store.linkThread({ featureId: feature.id, threadId: "thr_ext_wake" });

      let published = 0;
      const controller = createFeatureParkController({
        bb: {
          sdk: {
            threads: { get: async () => { throw new Error("should wake via link before SDK get"); } },
            environments: { get: async () => { throw new Error("unused"); } },
          },
        } as never,
        store,
        getCached: () => ({
          features: store.list(),
          adoptions: {},
          threadLinks: store.threadLinks(),
          dispatchPolicies: {},
          members: [],
          refLinks: [],
          homeProjects: {},
          featureProjectIds: [],
          memberScanFailures: [],
          meta: {},
        }),
        refresh: async () => ({
          features: store.list(),
          adoptions: {},
          threadLinks: store.threadLinks(),
          dispatchPolicies: {},
          members: [],
          refLinks: [],
          homeProjects: {},
          featureProjectIds: [],
          memberScanFailures: [],
          meta: {},
        }),
        publish: () => {
          published += 1;
        },
        invalidate: () => {},
      });

      await controller.handleThreadActivity("thr_ext_wake");
      assert.equal(store.find(feature.id)?.state, "active");
      assert.equal(published, 1);
      controller.dispose();
    } finally {
      db.close();
    }
  });
});
