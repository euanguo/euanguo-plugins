import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  PluginSidebarProject,
  PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";

import { BOT_PROVIDER_ID } from "../lib/domain/bots.ts";
import { threadIsWorking } from "../lib/domain/inbox.ts";
import { buildInboxView } from "../lib/domain/inbox-view.ts";
import {
  canPark,
  resolveShelf,
  type ThreadLifecycleRow,
  type ThreadShelf,
} from "../lib/domain/lifecycle.ts";
import type { WorkspaceEnvironmentDescriptor } from "../lib/domain/workspace.ts";
import {
  BOTS_VIRTUAL_WORKSPACE_KEY,
  computeHiddenAttention,
  noWorkspaceVirtualKey,
  resolveWorkspaceFamilies,
  type OrphanRootReason,
} from "../lib/domain/workspace-family-view.ts";
import {
  canParkWorkspaceTab,
  canPinWorkspaceTab,
  canSettleWorkspaceTab,
  canSnoozeWorkspaceTab,
  countWorkspaceThreads,
  explainWorkspaceTabParkBlocker,
  filterExternalFamilyChildren,
  filterWorkspaceTabFamilies,
  idleSettleableTabIds,
  orphanReasonLabel,
  resolveActiveFamily,
  resolveHeaderBackTarget,
  summarizeAllTabChildren,
  totalTabChildCount,
  type WorkspaceTab,
} from "../lib/domain/workspace-family-nav.ts";
import { workspaceTabs } from "../lib/domain/workspace-tabs.ts";
import { testWorkspaceIndex } from "./_workspace-index.ts";

const NOW = 1_750_000_000_000;

function makeEnvironment(
  id: string,
  projectId: string,
  dir: string,
  overrides: Partial<WorkspaceEnvironmentDescriptor> = {},
): WorkspaceEnvironmentDescriptor {
  return {
    id,
    projectId,
    hostId: "host_local",
    path: dir,
    isGitRepo: true,
    isWorktree: false,
    branchName: "main",
    name: null,
    providerId: "claude-code",
    workspaceDisplayKind: "other",
    ...overrides,
  };
}

function makeProject(
  id: string,
  name: string,
  isPersonal = false,
): PluginSidebarProject {
  return {
    id,
    name,
    isPersonal,
    href: `/projects/${id}`,
    settingsHref: `/projects/${id}/settings`,
  };
}

function makeThread(
  id: string,
  projectId: string,
  environmentId: string | null,
  overrides: Partial<PluginSidebarThread> = {},
): PluginSidebarThread {
  return {
    id,
    projectId,
    title: id,
    titleFallback: id,
    displayTitle: id,
    parentThreadId: null,
    parentNotifications: "auto",
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "codex",
    status: "idle",
    runtimeStatus: "idle",
    queuedWork: "none",
    hasPendingInteraction: false,
    activity: {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
    },
    indicator: "none",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    isArchived: false,
    archivedAt: null,
    isHidden: false,
    createdAt: 100,
    updatedAt: NOW - 10_000,
    lastReadAt: null,
    latestAttentionAt: NOW - 10_000,
    experimental_statusChangedAt: NOW - 10_000,
    experimental_workEnvironmentIds: [],
    environment:
      environmentId === null
        ? null
        : {
            id: environmentId,
            name: null,
            branchName: null,
            path: null,
            isWorktree: null,
            providerId: "claude-code",
            workspaceDisplayKind: null,
          },
    host: null,
    href: `/projects/${projectId}/threads/${id}`,
    ...overrides,
  };
}

function makeShelfFor(
  rows: ReadonlyMap<string, ThreadLifecycleRow>,
  now: number,
): (thread: PluginSidebarThread) => ThreadShelf {
  return (thread) =>
    resolveShelf(
      rows.get(thread.id),
      {
        hasPendingInteraction:
          thread.hasPendingInteraction ||
          thread.indicator === "waiting-for-input",
        isWorking: threadIsWorking(thread),
        isUnread: thread.isUnread,
        latestAttentionAt: thread.latestAttentionAt,
      },
      now,
    );
}

/** Matches production `hooks/use-harbor-state.ts` `canPark(signalsFor(thread))`. */
function threadCanPark(thread: PluginSidebarThread): boolean {
  return canPark({
    hasPendingInteraction: thread.hasPendingInteraction,
    isWorking: threadIsWorking(thread),
    isUnread: thread.isUnread,
    latestAttentionAt: thread.latestAttentionAt,
  });
}

const ENVIRONMENTS: Readonly<Record<string, WorkspaceEnvironmentDescriptor>> = {
  env_checkout: makeEnvironment("env_checkout", "proj_sample0001", "/work/acme-app", {
    branchName: "main",
    name: "acme-app",
  }),
  env_wt_checkout: makeEnvironment(
    "env_wt_checkout",
    "proj_sample0001",
    "/work/acme-app-wt-checkout",
    {
      isWorktree: true,
      branchName: "feat/checkout",
    },
  ),
  env_wt_notify: makeEnvironment(
    "env_wt_notify",
    "proj_sample0001",
    "/work/acme-app-wt-notify",
    {
      isWorktree: true,
      branchName: "feat/notify",
    },
  ),
  env_api_main: makeEnvironment("env_api_main", "proj_sample0002", "/work/acme-api", {
    branchName: "acme-api",
    name: "acme-api",
  }),
  env_api_wt: makeEnvironment(
    "env_api_wt",
    "proj_sample0002",
    "/work/acme-api-wt-billing",
    {
      isWorktree: true,
      branchName: "feat/billing",
    },
  ),
};

const PROJECT_DESCRIPTORS = {
  proj_sample0001: {
    projectId: "proj_sample0001",
    sourcePath: "/work/acme-app",
    sourceHostId: "host_local",
  },
  proj_sample0002: {
    projectId: "proj_sample0002",
    sourcePath: "/work/acme-api",
    sourceHostId: "host_local",
  },
};

const PROJECTS = [
  makeProject("proj_sample0001", "acme-app"),
  makeProject("proj_sample0002", "acme-api"),
];

const PROJECT_NAMES = new Map<string, string>([
  ["proj_sample0001", "acme-app"],
  ["proj_sample0002", "acme-api"],
]);

const INDEX = testWorkspaceIndex({
  environments: ENVIRONMENTS,
  projects: PROJECT_DESCRIPTORS,
});

const KEY_APP = "ws:host_local:/work/acme-app";
const KEY_WT_CHECKOUT = "ws:host_local:/work/acme-app-wt-checkout";
const KEY_WT_NOTIFY = "ws:host_local:/work/acme-app-wt-notify";
const KEY_API_MAIN = "ws:host_local:/work/acme-api";
const KEY_API_WT = "ws:host_local:/work/acme-api-wt-billing";

describe("Axis A: parentThreadId depth 0..4 and cycle breaking across workspaces", () => {
  it("tracks depths 0..4, immediate parent lineage, and step-by-step upward back navigation", () => {
    const chain = [
      makeThread("thr_sample0000", "proj_sample0001", "env_checkout", {
        createdAt: 10,
        displayTitle: "Root Depth 0",
      }),
      makeThread("thr_sample0001", "proj_sample0001", "env_checkout", {
        parentThreadId: "thr_sample0000",
        createdAt: 20,
        displayTitle: "Child Depth 1",
      }),
      makeThread("thr_sample0002", "proj_sample0001", "env_checkout", {
        parentThreadId: "thr_sample0001",
        createdAt: 30,
        displayTitle: "Grandchild Depth 2",
      }),
      makeThread("thr_sample0003", "proj_sample0001", "env_checkout", {
        parentThreadId: "thr_sample0002",
        createdAt: 40,
        displayTitle: "Great-Grandchild Depth 3",
      }),
      makeThread("thr_sample0004", "proj_sample0001", "env_checkout", {
        parentThreadId: "thr_sample0003",
        createdAt: 50,
        displayTitle: "Deep Leaf Depth 4",
      }),
    ];

    const tabs = workspaceTabs(chain, KEY_APP, "thr_sample0004", INDEX, NOW, {
      projectNames: PROJECT_NAMES,
    });
    assert.equal(tabs.length, 1);
    const rootTab = tabs[0];
    assert.ok(rootTab);
    assert.equal(rootTab.thread.id, "thr_sample0000");
    assert.equal(rootTab.childCount, 4);
    assert.equal(rootTab.totalChildCount, 4);
    assert.deepEqual(
      rootTab.children.map((entry) => [
        entry.thread.id,
        entry.depth,
        entry.immediateParentId,
        entry.immediateParentTitle,
      ]),
      [
        ["thr_sample0001", 1, "thr_sample0000", "Root Depth 0"],
        ["thr_sample0002", 2, "thr_sample0001", "Child Depth 1"],
        ["thr_sample0003", 3, "thr_sample0002", "Grandchild Depth 2"],
        ["thr_sample0004", 4, "thr_sample0003", "Great-Grandchild Depth 3"],
      ],
    );

    // Walking upward from depth 4 hits 3 -> 2 -> 1 -> 0 -> null cleanly.
    const walkedIds: string[] = [];
    let cursor: string | null = "thr_sample0004";
    while (cursor !== null) {
      walkedIds.push(cursor);
      const activeFamily = resolveActiveFamily(tabs, chain, cursor);
      const back = resolveHeaderBackTarget({
        activeFamily,
        activeThreadId: cursor,
      });
      if (cursor === "thr_sample0000") {
        assert.equal(back, null);
        break;
      }
      assert.ok(back !== null);
      assert.equal(back.kind, "parent");
      assert.equal(back.reasonLabel, null);
      cursor = back.threadId;
    }
    assert.deepEqual(walkedIds, [
      "thr_sample0004",
      "thr_sample0003",
      "thr_sample0002",
      "thr_sample0001",
      "thr_sample0000",
    ]);
  });

  it("breaks same-workspace and self-loop cycles cleanly without orphan ping-pong", () => {
    const threads = [
      makeThread("thr_sample0001", "proj_sample0001", "env_checkout", {
        parentThreadId: "thr_sample0002",
        createdAt: 10,
      }),
      makeThread("thr_sample0002", "proj_sample0001", "env_checkout", {
        parentThreadId: "thr_sample0001",
        createdAt: 20,
      }),
      makeThread("thr_sample0003", "proj_sample0001", "env_checkout", {
        parentThreadId: "thr_sample0003",
        createdAt: 30,
      }),
    ];

    const tabs = workspaceTabs(threads, KEY_APP, "thr_sample0001", INDEX, NOW);
    assert.equal(tabs.length, 2);

    const anchorTab = tabs.find((entry) => entry.thread.id === "thr_sample0001");
    assert.ok(anchorTab);
    assert.equal(anchorTab.orphanReason, null);
    assert.equal(anchorTab.externalParent, null);
    assert.equal(anchorTab.isOrphanFallback, false);
    assert.deepEqual(
      anchorTab.children.map((entry) => entry.thread.id),
      ["thr_sample0002"],
    );
    assert.equal(
      resolveHeaderBackTarget({
        activeFamily: resolveActiveFamily(tabs, threads, "thr_sample0001"),
        activeThreadId: "thr_sample0001",
      }),
      null,
    );

    const selfLoopTab = tabs.find((entry) => entry.thread.id === "thr_sample0003");
    assert.ok(selfLoopTab);
    assert.equal(selfLoopTab.orphanReason, null);
    assert.equal(selfLoopTab.externalParent, null);
    assert.equal(selfLoopTab.childCount, 0);
    assert.equal(selfLoopTab.externalChildCount, 0);
  });

  it("breaks 2-node and 3-node cross-workspace/cross-project parent cycles at the smallest ID", () => {
    // 2-node cross-workspace cycle: thr_sample0001 (W1) <-> thr_sample0002 (W2)
    const twoNode = [
      makeThread("thr_sample0001", "proj_sample0001", "env_checkout", {
        parentThreadId: "thr_sample0002",
        displayTitle: "Cycle Anchor W1",
        createdAt: 10,
      }),
      makeThread("thr_sample0002", "proj_sample0001", "env_wt_checkout", {
        parentThreadId: "thr_sample0001",
        displayTitle: "Cycle Peer W2",
        createdAt: 20,
      }),
    ];

    const tabsW1 = workspaceTabs(twoNode, KEY_APP, "thr_sample0001", INDEX, NOW);
    const tabsW2 = workspaceTabs(
      twoNode,
      KEY_WT_CHECKOUT,
      "thr_sample0002",
      INDEX,
      NOW,
    );

    const tab1 = tabsW1[0];
    const tab2 = tabsW2[0];
    assert.ok(tab1 && tab2);
    assert.equal(tab1.orphanReason, null);
    assert.equal(tab1.externalParent, null);
    assert.deepEqual(
      tab1.externalChildren?.map((entry) => entry.thread.id),
      ["thr_sample0002"],
    );
    assert.equal(tab2.orphanReason, "cross-workspace");
    assert.equal(tab2.externalParent?.id, "thr_sample0001");
    assert.deepEqual(tab2.externalChildren, []);

    // Back from W2 lands on W1 anchor and terminates (no ping-pong!).
    const backFrom2 = resolveHeaderBackTarget({
      activeFamily: resolveActiveFamily(tabsW2, twoNode, "thr_sample0002"),
      activeThreadId: "thr_sample0002",
    });
    assert.deepEqual(backFrom2, {
      kind: "external-parent",
      threadId: "thr_sample0001",
      title: "Cycle Anchor W1",
      reasonLabel: "another workspace",
    });
    assert.equal(
      resolveHeaderBackTarget({
        activeFamily: resolveActiveFamily(tabsW1, twoNode, "thr_sample0001"),
        activeThreadId: "thr_sample0001",
      }),
      null,
    );

    // 3-node cross-workspace/cross-project cycle + tail entering cycle:
    // thr_sample0010 (app) -> parent thr_sample0020 (wt_checkout) -> parent thr_sample0030 (api_wt) -> parent thr_sample0010
    // tail thr_sample0040 (wt_notify) -> parent thr_sample0020
    const threeNode = [
      makeThread("thr_sample0010", "proj_sample0001", "env_checkout", {
        parentThreadId: "thr_sample0020",
        displayTitle: "Node 10 Anchor",
        createdAt: 10,
      }),
      makeThread("thr_sample0020", "proj_sample0001", "env_wt_checkout", {
        parentThreadId: "thr_sample0030",
        displayTitle: "Node 20 Worktree",
        createdAt: 20,
      }),
      makeThread("thr_sample0030", "proj_sample0002", "env_api_wt", {
        parentThreadId: "thr_sample0010",
        displayTitle: "Node 30 API",
        createdAt: 30,
      }),
      makeThread("thr_sample0040", "proj_sample0001", "env_wt_notify", {
        parentThreadId: "thr_sample0020",
        displayTitle: "Node 40 Tail",
        createdAt: 40,
      }),
    ];

    const scopeById = new Map<string, string>([
      ["thr_sample0010", KEY_APP],
      ["thr_sample0020", KEY_WT_CHECKOUT],
      ["thr_sample0030", KEY_API_WT],
      ["thr_sample0040", KEY_WT_NOTIFY],
    ]);

    const tabs10 = workspaceTabs(threeNode, KEY_APP, "thr_sample0010", INDEX, NOW, {
      projectNames: PROJECT_NAMES,
    });
    assert.equal(tabs10[0]?.orphanReason, null);
    assert.equal(tabs10[0]?.externalParent, null);
    assert.deepEqual(
      tabs10[0]?.externalChildren?.map((entry) => [entry.thread.id, entry.depth]),
      [
        ["thr_sample0030", 1],
        ["thr_sample0020", 2],
        ["thr_sample0040", 3],
      ],
    );

    // Following Back-to-parent from the tail walks 40 -> 20 -> 30 -> 10 -> null without looping.
    const hopOrder: string[] = [];
    let currentId: string | null = "thr_sample0040";
    for (let step = 0; step < 8 && currentId !== null; step += 1) {
      hopOrder.push(currentId);
      const wsKey = scopeById.get(currentId);
      assert.ok(wsKey);
      const wsTabs = workspaceTabs(threeNode, wsKey, currentId, INDEX, NOW, {
        projectNames: PROJECT_NAMES,
      });
      const back = resolveHeaderBackTarget({
        activeFamily: resolveActiveFamily(wsTabs, threeNode, currentId),
        activeThreadId: currentId,
      });
      currentId = back?.threadId ?? null;
    }
    assert.deepEqual(hopOrder, [
      "thr_sample0040",
      "thr_sample0020",
      "thr_sample0030",
      "thr_sample0010",
    ]);
  });
});

describe("Axis B: all 7 OrphanRootReasons across standalone and compound variants", () => {
  interface OrphanFixtureCase {
    readonly reason: OrphanRootReason;
    readonly expectedLabel: string;
    readonly parentThread: PluginSidebarThread | null;
    readonly parentId: string;
    readonly lifecycleRows?: ReadonlyMap<string, ThreadLifecycleRow>;
  }

  const cases: readonly OrphanFixtureCase[] = [
    {
      reason: "cross-workspace",
      expectedLabel: "another workspace",
      parentId: "thr_parent_ws",
      parentThread: makeThread("thr_parent_ws", "proj_sample0001", "env_wt_checkout", {
        displayTitle: "Worktree Parent",
        createdAt: 1,
      }),
    },
    {
      reason: "cross-project",
      expectedLabel: "another project",
      parentId: "thr_parent_proj",
      parentThread: makeThread("thr_parent_proj", "proj_sample0002", "env_api_main", {
        displayTitle: "API Project Parent",
        createdAt: 1,
      }),
    },
    {
      reason: "archived",
      expectedLabel: "archived",
      parentId: "thr_parent_arch",
      parentThread: makeThread("thr_parent_arch", "proj_sample0001", "env_checkout", {
        displayTitle: "Archived Parent",
        isArchived: true,
        createdAt: 1,
      }),
    },
    {
      reason: "settled",
      expectedLabel: "settled",
      parentId: "thr_parent_settled",
      parentThread: makeThread("thr_parent_settled", "proj_sample0001", "env_checkout", {
        displayTitle: "Settled Parent",
        isArchived: true,
        createdAt: 1,
      }),
      lifecycleRows: new Map([
        [
          "thr_parent_settled",
          {
            threadId: "thr_parent_settled",
            settledAt: NOW - 5_000,
            snoozedUntil: null,
            snoozedAt: null,
          },
        ],
      ]),
    },
    {
      reason: "snoozed",
      expectedLabel: "snoozed",
      parentId: "thr_parent_snoozed",
      parentThread: makeThread("thr_parent_snoozed", "proj_sample0001", "env_checkout", {
        displayTitle: "Snoozed Parent",
        createdAt: 1,
      }),
      lifecycleRows: new Map([
        [
          "thr_parent_snoozed",
          {
            threadId: "thr_parent_snoozed",
            settledAt: null,
            snoozedUntil: NOW + 60_000,
            snoozedAt: NOW - 5_000,
          },
        ],
      ]),
    },
    {
      reason: "hidden",
      expectedLabel: "hidden",
      parentId: "thr_parent_hidden",
      parentThread: makeThread("thr_parent_hidden", "proj_sample0001", "env_checkout", {
        displayTitle: "Hidden Quiet Parent",
        isHidden: true,
        createdAt: 1,
      }),
    },
    {
      reason: "missing",
      expectedLabel: "missing",
      parentId: "thr_parent_deleted",
      parentThread: null,
    },
  ];

  it("verifies standalone, 0-local+2-external, and 1-local+1-external variants for every reason", () => {
    for (const fixture of cases) {
      assert.equal(orphanReasonLabel(fixture.reason), fixture.expectedLabel);
      const rows = fixture.lifecycleRows ?? new Map<string, ThreadLifecycleRow>();
      const parkedThreadIds = new Set(rows.keys());
      const shelfFor = makeShelfFor(rows, NOW);
      const baseParentList = fixture.parentThread === null ? [] : [fixture.parentThread];

      const orphanRoot = makeThread(
        `thr_orphan_${fixture.reason}`,
        "proj_sample0001",
        "env_checkout",
        {
          parentThreadId: fixture.parentId,
          displayTitle: `Orphan ${fixture.reason}`,
          createdAt: 10,
        },
      );

      // Variant 1: Standalone (0 local, 0 external) -> orphan-child
      const standaloneThreads = [...baseParentList, orphanRoot];
      const standaloneTabs = workspaceTabs(
        standaloneThreads,
        KEY_APP,
        orphanRoot.id,
        INDEX,
        NOW,
        { parkedThreadIds, shelfFor, projectNames: PROJECT_NAMES },
      );
      const standaloneTab = standaloneTabs.find((t) => t.thread.id === orphanRoot.id);
      assert.ok(standaloneTab, `standalone tab missing for ${fixture.reason}`);
      assert.equal(standaloneTab.isOrphanFallback, true);
      assert.equal(standaloneTab.orphanReason, fixture.reason);
      assert.equal(standaloneTab.externalParent?.id ?? null, fixture.parentThread?.id ?? null);
      assert.equal(totalTabChildCount(standaloneTab), 0);
      assert.equal(canPinWorkspaceTab(standaloneTab), true);

      const standaloneActive = resolveActiveFamily(
        standaloneTabs,
        standaloneThreads,
        orphanRoot.id,
      );
      assert.equal(standaloneActive.kind, "orphan-child");
      const standaloneBack = resolveHeaderBackTarget({
        activeFamily: standaloneActive,
        activeThreadId: orphanRoot.id,
      });
      if (fixture.parentThread === null) {
        assert.equal(standaloneBack, null);
      } else {
        assert.deepEqual(standaloneBack, {
          kind: "external-parent",
          threadId: fixture.parentThread.id,
          title: fixture.parentThread.displayTitle,
          reasonLabel: fixture.expectedLabel,
        });
      }

      // Variant 2: Compound (0 local + 2 external) -> attached!
      const extChildA = makeThread(
        `thr_ext_a_${fixture.reason}`,
        "proj_sample0001",
        "env_wt_notify",
        {
          parentThreadId: orphanRoot.id,
          displayTitle: "External Notify Child",
          createdAt: 20,
        },
      );
      const extChildB = makeThread(
        `thr_ext_b_${fixture.reason}`,
        "proj_sample0002",
        "env_api_wt",
        {
          parentThreadId: orphanRoot.id,
          displayTitle: "External API Child",
          createdAt: 25,
        },
      );
      const extOnlyThreads = [...baseParentList, orphanRoot, extChildA, extChildB];
      const extOnlyTabs = workspaceTabs(
        extOnlyThreads,
        KEY_APP,
        orphanRoot.id,
        INDEX,
        NOW,
        { parkedThreadIds, shelfFor, projectNames: PROJECT_NAMES },
      );
      const extOnlyTab = extOnlyTabs.find((t) => t.thread.id === orphanRoot.id);
      assert.ok(extOnlyTab);
      assert.equal(extOnlyTab.childCount, 0);
      assert.equal(extOnlyTab.externalChildCount, 2);
      assert.equal(totalTabChildCount(extOnlyTab), 2);
      assert.equal(canPinWorkspaceTab(extOnlyTab), true);

      const extOnlyActive = resolveActiveFamily(
        extOnlyTabs,
        extOnlyThreads,
        orphanRoot.id,
      );
      assert.equal(extOnlyActive.kind, "attached");
      if (extOnlyActive.kind === "attached") {
        assert.equal(extOnlyActive.isChild, false);
        assert.equal(extOnlyActive.orphanReason, fixture.reason);
      }
      const extOnlyBack = resolveHeaderBackTarget({
        activeFamily: extOnlyActive,
        activeThreadId: orphanRoot.id,
      });
      if (fixture.parentThread === null) {
        assert.equal(extOnlyBack, null);
      } else {
        assert.equal(extOnlyBack?.kind, "external-parent");
        assert.equal(extOnlyBack?.threadId, fixture.parentThread.id);
        assert.equal(extOnlyBack?.reasonLabel, fixture.expectedLabel);
      }

      // Variant 3: Compound (1 local + 1 external) -> child steps to orphan root first, then external parent
      const localChild = makeThread(
        `thr_local_${fixture.reason}`,
        "proj_sample0001",
        "env_checkout",
        {
          parentThreadId: orphanRoot.id,
          displayTitle: "Local Worker",
          createdAt: 30,
        },
      );
      const mixedThreads = [...baseParentList, orphanRoot, localChild, extChildA];
      const mixedTabs = workspaceTabs(
        mixedThreads,
        KEY_APP,
        localChild.id,
        INDEX,
        NOW,
        { parkedThreadIds, shelfFor, projectNames: PROJECT_NAMES },
      );
      const mixedTab = mixedTabs.find((t) => t.thread.id === orphanRoot.id);
      assert.ok(mixedTab);
      assert.equal(mixedTab.childCount, 1);
      assert.equal(mixedTab.externalChildCount, 1);
      assert.equal(totalTabChildCount(mixedTab), 2);
      assert.equal(canPinWorkspaceTab(mixedTab), true);

      const childBack = resolveHeaderBackTarget({
        activeFamily: resolveActiveFamily(mixedTabs, mixedThreads, localChild.id),
        activeThreadId: localChild.id,
      });
      assert.deepEqual(childBack, {
        kind: "parent",
        threadId: orphanRoot.id,
        title: orphanRoot.displayTitle,
        reasonLabel: null,
      });
    }
  });
});

describe("Axis C: reverse externalChildren, intermediate bridging, non-duplication, and I1 isolation", () => {
  it("labels cross-workspace, cross-project, and virtual external descendants accurately", () => {
    const root = makeThread("thr_root", "proj_sample0001", "env_checkout", {
      displayTitle: "Release Coordinator",
      createdAt: 1,
    });
    const sameProjectWorktree = makeThread(
      "thr_ext_wt",
      "proj_sample0001",
      "env_wt_checkout",
      {
        parentThreadId: root.id,
        displayTitle: "Checkout Worktree",
        createdAt: 10,
      },
    );
    const crossProjectBranch = makeThread(
      "thr_ext_api_wt",
      "proj_sample0002",
      "env_api_wt",
      {
        parentThreadId: root.id,
        displayTitle: "API Billing Branch",
        createdAt: 20,
      },
    );
    const crossProjectMainSameLabel = makeThread(
      "thr_ext_api_main",
      "proj_sample0002",
      "env_api_main",
      {
        parentThreadId: root.id,
        displayTitle: "API Main Checkout",
        createdAt: 30,
      },
    );
    const botChild = makeThread("thr_ext_bot", "proj_sample0001", null, {
      parentThreadId: root.id,
      providerId: BOT_PROVIDER_ID,
      displayTitle: "Triage Bot",
      createdAt: 40,
    });
    const noWsChild = makeThread("thr_ext_nows", "proj_sample0002", null, {
      parentThreadId: root.id,
      displayTitle: "API Scratch Chat",
      createdAt: 50,
    });

    const threads = [
      root,
      sameProjectWorktree,
      crossProjectBranch,
      crossProjectMainSameLabel,
      botChild,
      noWsChild,
    ];
    const withNames = workspaceTabs(threads, KEY_APP, root.id, INDEX, NOW, {
      projectNames: PROJECT_NAMES,
    });
    const ext = withNames[0]?.externalChildren ?? [];
    assert.deepEqual(
      ext.map((entry) => [
        entry.thread.id,
        entry.scopeKind,
        entry.scopeLabel,
        entry.workspaceKey,
      ]),
      [
        ["thr_ext_nows", "cross-project", "acme-api", noWorkspaceVirtualKey("proj_sample0002")],
        ["thr_ext_bot", "cross-workspace", "Bots", BOTS_VIRTUAL_WORKSPACE_KEY],
        ["thr_ext_api_main", "cross-project", "acme-api", KEY_API_MAIN],
        ["thr_ext_api_wt", "cross-project", "acme-api › feat/billing", KEY_API_WT],
        ["thr_ext_wt", "cross-workspace", "feat/checkout", KEY_WT_CHECKOUT],
      ],
    );

    // Without projectNames, cross-project falls back to workspace label or ownerProjectId.
    const withoutNames = workspaceTabs(threads, KEY_APP, root.id, INDEX, NOW);
    const extNoNames = new Map(
      (withoutNames[0]?.externalChildren ?? []).map((entry) => [
        entry.thread.id,
        entry.scopeLabel,
      ]),
    );
    assert.equal(extNoNames.get("thr_ext_nows"), "proj_sample0002");
    assert.equal(extNoNames.get("thr_ext_api_wt"), "feat/billing");
    assert.equal(extNoNames.get("thr_ext_bot"), "Bots");
  });

  it("bridges intermediate settled, snoozed, archived, and hidden parents without double-counting promoted local grandchildren", () => {
    const bridgeKinds = ["settled", "snoozed", "archived", "hidden"] as const;

    for (const kind of bridgeKinds) {
      const root = makeThread(`thr_root_${kind}`, "proj_sample0001", "env_checkout", {
        displayTitle: `Root ${kind}`,
        createdAt: 1,
      });
      const bridge = makeThread(
        `thr_bridge_${kind}`,
        "proj_sample0001",
        "env_checkout",
        {
          parentThreadId: root.id,
          displayTitle: `Bridge ${kind}`,
          createdAt: 5,
          isArchived: kind === "archived" || kind === "settled",
          isHidden: kind === "hidden",
        },
      );
      const extGrand = makeThread(
        `thr_ext_grand_${kind}`,
        "proj_sample0001",
        "env_wt_checkout",
        {
          parentThreadId: bridge.id,
          displayTitle: `External Grand ${kind}`,
          createdAt: 10,
        },
      );
      const localGrand = makeThread(
        `thr_local_grand_${kind}`,
        "proj_sample0001",
        "env_checkout",
        {
          parentThreadId: bridge.id,
          displayTitle: `Local Grand ${kind}`,
          createdAt: 15,
        },
      );
      const extUnderLocalGrand = makeThread(
        `thr_ext_great_${kind}`,
        "proj_sample0002",
        "env_api_wt",
        {
          parentThreadId: localGrand.id,
          displayTitle: `External Under Local Grand ${kind}`,
          createdAt: 20,
        },
      );

      const rows = new Map<string, ThreadLifecycleRow>();
      if (kind === "settled") {
        rows.set(bridge.id, {
          threadId: bridge.id,
          settledAt: NOW - 5_000,
          snoozedUntil: null,
          snoozedAt: null,
        });
      } else if (kind === "snoozed") {
        rows.set(bridge.id, {
          threadId: bridge.id,
          settledAt: null,
          snoozedUntil: NOW + 60_000,
          snoozedAt: NOW - 5_000,
        });
      }

      const threads = [root, bridge, extGrand, localGrand, extUnderLocalGrand];
      const tabs = workspaceTabs(threads, KEY_APP, root.id, INDEX, NOW, {
        parkedThreadIds: new Set(rows.keys()),
        shelfFor: makeShelfFor(rows, NOW),
        projectNames: PROJECT_NAMES,
      });

      // Exactly 2 root tabs in W1: `root` and promoted `localGrand` (bridge is excluded).
      assert.deepEqual(
        tabs.map((entry) => entry.thread.id),
        [localGrand.id, root.id],
      );

      const rootTab = tabs.find((entry) => entry.thread.id === root.id);
      const localGrandTab = tabs.find((entry) => entry.thread.id === localGrand.id);
      assert.ok(rootTab && localGrandTab);

      // `root` bridges across `bridge` to discover `extGrand` at depth 2,
      // while NEVER double-counting `localGrand` or stealing `extUnderLocalGrand`.
      assert.equal(rootTab.childCount, 0);
      assert.deepEqual(
        rootTab.externalChildren?.map((entry) => [
          entry.thread.id,
          entry.depth,
          entry.immediateParentId,
          entry.immediateParentTitle,
        ]),
        [[extGrand.id, 2, bridge.id, bridge.displayTitle]],
      );

      // `localGrand` owns its own orphan reason and its own external child at depth 1.
      assert.equal(localGrandTab.orphanReason, kind);
      assert.equal(localGrandTab.externalParent?.id, bridge.id);
      assert.deepEqual(
        localGrandTab.externalChildren?.map((entry) => [
          entry.thread.id,
          entry.depth,
          entry.immediateParentId,
        ]),
        [[extUnderLocalGrand.id, 1, localGrand.id]],
      );
    }
  });

  it("bridges archived external intermediate parents and preserves strict I1 rollup isolation", () => {
    const quietRoot = makeThread("thr_quiet_root", "proj_sample0001", "env_checkout", {
      displayTitle: "Quiet Coordinator",
      createdAt: 1,
    });
    const archivedExtMid = makeThread(
      "thr_arch_ext_mid",
      "proj_sample0001",
      "env_wt_checkout",
      {
        parentThreadId: quietRoot.id,
        displayTitle: "Archived Worktree Mid",
        isArchived: true,
        createdAt: 5,
      },
    );
    const failedExtLeaf = makeThread(
      "thr_failed_ext_leaf",
      "proj_sample0002",
      "env_api_wt",
      {
        parentThreadId: archivedExtMid.id,
        displayTitle: "Failed API Leaf",
        indicator: "unread-error",
        createdAt: 10,
      },
    );
    const waitingExtSibling = makeThread(
      "thr_waiting_ext",
      "proj_sample0001",
      "env_wt_notify",
      {
        parentThreadId: quietRoot.id,
        displayTitle: "Waiting Notify Worker",
        hasPendingInteraction: true,
        createdAt: 15,
      },
    );

    const threads = [quietRoot, archivedExtMid, failedExtLeaf, waitingExtSibling];
    const tabs = workspaceTabs(threads, KEY_APP, quietRoot.id, INDEX, NOW, {
      projectNames: PROJECT_NAMES,
    });
    const rootTab = tabs[0];
    assert.ok(rootTab);

    // Discovered both live external descendants (bridging across archivedExtMid).
    assert.deepEqual(
      rootTab.externalChildren?.map((entry) => [
        entry.thread.id,
        entry.depth,
        entry.immediateParentId,
      ]),
      [
        ["thr_waiting_ext", 1, "thr_quiet_root"],
        ["thr_failed_ext_leaf", 2, "thr_arch_ext_mid"],
      ],
    );

    // Strict I1 isolation: tab.status and sidebar WorkspaceNode.rollup stay inactive!
    assert.equal(rootTab.status.kind, "inactive");
    assert.equal(rootTab.selfStatus.kind, "inactive");
    assert.equal(rootTab.childrenStatus, null);
    assert.equal(rootTab.externalChildrenStatus?.kind, "failed");
    assert.equal(rootTab.allChildrenStatus?.kind, "failed");
    assert.equal(
      computeHiddenAttention({
        tabs,
        hiddenTabIds: new Set([quietRoot.id]),
        now: NOW,
      }),
      null,
    );

    const view = buildInboxView({
      threads,
      projects: PROJECTS,
      parkedThreadIds: new Set(),
      shelfFor: () => "active",
      wakeAtFor: () => null,
      now: NOW,
      filterPreset: "all",
      searchQuery: "",
      selectedRootIds: new Set(),
      selectionMode: false,
      groupScope: { kind: "all" },
      organization: { assignment: {}, sections: [] },
      organizationIds: new Set(),
      groups: [],
      viewPreferences: {
        organizationMode: "project",
        projectSort: "manual",
        threadSort: "manual",
        worktreeSort: "manual",
      },
      projectOrder: {},
      familyOrder: {},
      workspaceOrder: {},
      paths: { environments: ENVIRONMENTS, projects: PROJECT_DESCRIPTORS },
      repoFacts: { repoKeyByProject: {} },
      workspaceOwnership: undefined,
      workspaceIndex: INDEX,
      sidebarMode: "workspaces",
      activeThreadId: quietRoot.id,
      mergeRepos: false,
      features: [],
      featureAdoptions: {},
    });
    const appWs = view.treeNodes
      .flatMap((group) => group.projects)
      .find((project) => project.project.id === "proj_sample0001")
      ?.workspaces.find((ws) => ws.ref.key === KEY_APP);
    assert.ok(appWs);
    assert.equal(appWs.rollup.kind, rootTab.status.kind);
    assert.equal(appWs.rollup.failed, 0);
    assert.equal(appWs.rollup.needsYou, 0);
  });

  it("hides still-settled external children while surfacing woken settled external children", () => {
    const root = makeThread("thr_root_wake", "proj_sample0001", "env_checkout", {
      createdAt: 1,
    });
    const settledExt = makeThread("thr_ext_settled", "proj_sample0001", "env_wt_checkout", {
      parentThreadId: root.id,
      isArchived: true,
      latestAttentionAt: NOW - 10_000,
      createdAt: 10,
    });
    const wokenExt = makeThread("thr_ext_woken", "proj_sample0001", "env_wt_notify", {
      parentThreadId: root.id,
      isArchived: true,
      indicator: "runtime",
      latestAttentionAt: NOW - 1_000,
      createdAt: 20,
    });
    const rows = new Map<string, ThreadLifecycleRow>([
      [
        settledExt.id,
        {
          threadId: settledExt.id,
          settledAt: NOW - 5_000,
          snoozedUntil: null,
          snoozedAt: null,
        },
      ],
      [
        wokenExt.id,
        {
          threadId: wokenExt.id,
          settledAt: NOW - 5_000,
          snoozedUntil: null,
          snoozedAt: null,
        },
      ],
    ]);
    const tabs = workspaceTabs([root, settledExt, wokenExt], KEY_APP, root.id, INDEX, NOW, {
      parkedThreadIds: new Set(rows.keys()),
      shelfFor: makeShelfFor(rows, NOW),
    });
    assert.deepEqual(
      tabs[0]?.externalChildren?.map((entry) => entry.thread.id),
      [wokenExt.id],
    );
  });
});

describe("Axis D: adopted Captain links, virtual scopes, and cross-scope family search", () => {
  it("resolves adopted Captain back target only when no native parent exists and guards self-links", () => {
    const root = makeThread("thr_crew_root", "proj_sample0001", "env_checkout", {
      displayTitle: "Adopted Crew Root",
      createdAt: 10,
    });
    const child = makeThread("thr_crew_child", "proj_sample0001", "env_checkout", {
      parentThreadId: root.id,
      displayTitle: "Crew Subthread",
      createdAt: 20,
    });
    const threads = [root, child];
    const tabs = workspaceTabs(threads, KEY_APP, root.id, INDEX, NOW);

    const captainMember = {
      captainThreadId: "thr_captain_main",
      captainTitle: "Fallback Captain Title",
      origin: "adopted" as const,
    };

    // Root with no native parent -> resolves live title from threadTitleById.
    assert.deepEqual(
      resolveHeaderBackTarget({
        activeFamily: resolveActiveFamily(tabs, threads, root.id),
        activeThreadId: root.id,
        captainMember,
        threadTitleById: new Map([["thr_captain_main", "Live Captain Title"]]),
      }),
      {
        kind: "captain",
        threadId: "thr_captain_main",
        title: "Live Captain Title",
        reasonLabel: "Captain",
      },
    );

    // Falls back to stored captainTitle when threadTitleById omits the captain.
    assert.equal(
      resolveHeaderBackTarget({
        activeFamily: resolveActiveFamily(tabs, threads, root.id),
        activeThreadId: root.id,
        captainMember,
      })?.title,
      "Fallback Captain Title",
    );

    // Self-guard: never points a thread back to itself.
    assert.equal(
      resolveHeaderBackTarget({
        activeFamily: resolveActiveFamily(tabs, threads, root.id),
        activeThreadId: root.id,
        captainMember: {
          captainThreadId: root.id,
          captainTitle: "Self",
          origin: "adopted",
        },
      }),
      null,
    );

    // Spawned crew with no native parent does not fabricate a captain back-link.
    assert.equal(
      resolveHeaderBackTarget({
        activeFamily: resolveActiveFamily(tabs, threads, root.id),
        activeThreadId: root.id,
        captainMember: {
          captainThreadId: "thr_captain_main",
          captainTitle: "Captain",
          origin: "spawned",
        },
      }),
      null,
    );

    // Native local parent takes priority over adopted Captain link.
    assert.deepEqual(
      resolveHeaderBackTarget({
        activeFamily: resolveActiveFamily(tabs, threads, child.id),
        activeThreadId: child.id,
        captainMember,
      }),
      {
        kind: "parent",
        threadId: root.id,
        title: root.displayTitle,
        reasonLabel: null,
      },
    );
  });

  it("supports bidirectional virtual __bots__ <-> physical workspace relationships and family search", () => {
    const botRoot = makeThread("thr_bot_root", "proj_sample0001", null, {
      providerId: BOT_PROVIDER_ID,
      displayTitle: "Release Bot",
      createdAt: 1,
    });
    const repoChild = makeThread("thr_repo_child", "proj_sample0001", "env_checkout", {
      parentThreadId: botRoot.id,
      displayTitle: "Repo Worker",
      createdAt: 10,
    });
    const settledMid = makeThread(
      "thr_settled_mid",
      "proj_sample0001",
      "env_checkout",
      {
        parentThreadId: repoChild.id,
        displayTitle: "Order Notification Bridge",
        isArchived: true,
        createdAt: 15,
      },
    );
    const apiGrand = makeThread("thr_api_grand", "proj_sample0002", "env_api_wt", {
      parentThreadId: settledMid.id,
      displayTitle: "Billing Webhook",
      indicator: "runtime",
      createdAt: 20,
    });
    const unrelatedTab = makeThread(
      "thr_unrelated",
      "proj_sample0001",
      "env_checkout",
      {
        displayTitle: "Unrelated Cleanup",
        createdAt: 25,
      },
    );

    const rows = new Map<string, ThreadLifecycleRow>([
      [
        settledMid.id,
        {
          threadId: settledMid.id,
          settledAt: NOW - 5_000,
          snoozedUntil: null,
          snoozedAt: null,
        },
      ],
    ]);
    const opts = {
      parkedThreadIds: new Set(rows.keys()),
      shelfFor: makeShelfFor(rows, NOW),
      projectNames: PROJECT_NAMES,
    };
    const threads = [botRoot, repoChild, settledMid, apiGrand, unrelatedTab];

    // From __bots__: discovers repoChild (depth 1) and apiGrand (depth 3, bridging settledMid).
    const botFamilies = resolveWorkspaceFamilies({
      threads,
      workspaceKey: BOTS_VIRTUAL_WORKSPACE_KEY,
      index: INDEX,
      ...opts,
    });
    assert.equal(botFamilies.length, 1);
    assert.deepEqual(
      botFamilies[0]?.externalDescendants.map((entry) => [
        entry.thread.id,
        entry.depth,
        entry.scopeKind,
      ]),
      [
        ["thr_repo_child", 1, "cross-workspace"],
        ["thr_api_grand", 3, "cross-project"],
      ],
    );

    // From physical workspace: repoChild is orphan root with externalParent=botRoot and externalChild=apiGrand.
    const appTabs = workspaceTabs(threads, KEY_APP, repoChild.id, INDEX, NOW, opts);
    assert.equal(countWorkspaceThreads(appTabs), 3); // unrelatedTab + repoChild + apiGrand

    const repoTab = appTabs.find((entry) => entry.thread.id === repoChild.id);
    assert.ok(repoTab);
    assert.equal(repoTab.orphanReason, "cross-workspace");
    assert.equal(repoTab.externalParent?.id, botRoot.id);
    assert.deepEqual(summarizeAllTabChildren(repoTab), {
      failed: 0,
      needsYou: 0,
      working: 1,
      unread: 0,
    });

    // Search matches external child by bridged immediateParentTitle and scopeLabel, force-expanding cleanly.
    const byBridgeTitle = filterWorkspaceTabFamilies(appTabs, "order notification");
    assert.deepEqual(
      byBridgeTitle.map((match) => match.tab.thread.id),
      [repoChild.id],
    );
    assert.equal(byBridgeTitle[0]?.forceExpand, true);
    assert.deepEqual(
      byBridgeTitle[0]?.visibleExternalChildren?.map((entry) => entry.thread.id),
      [apiGrand.id],
    );

    const byScope = filterExternalFamilyChildren(
      repoTab.externalChildren ?? [],
      "feat/billing",
    );
    assert.deepEqual(
      byScope.map((entry) => entry.thread.id),
      [apiGrand.id],
    );

    // With allThreadsById, searching an external grandchild under a local child bridged via settledMid keeps the ancestor.
    const localParent = makeThread("thr_local_p", "proj_sample0001", "env_checkout", {
      parentThreadId: repoChild.id,
      displayTitle: "Local Parent",
      createdAt: 12,
    });
    const bridgedUnderLocal = {
      ...settledMid,
      parentThreadId: localParent.id,
    };
    const deepThreads = [botRoot, repoChild, localParent, bridgedUnderLocal, apiGrand];
    const deepTabs = workspaceTabs(deepThreads, KEY_APP, repoChild.id, INDEX, NOW, opts);
    const allById = new Map(deepThreads.map((entry) => [entry.id, entry]));
    const deepMatch = filterWorkspaceTabFamilies(deepTabs, "billing webhook", allById);
    assert.equal(deepMatch.length, 1);
    assert.deepEqual(
      deepMatch[0]?.visibleChildren.map((entry) => entry.thread.id),
      [localParent.id],
    );
    assert.deepEqual(
      deepMatch[0]?.visibleExternalChildren?.map((entry) => entry.thread.id),
      [apiGrand.id],
    );
  });
});

describe("Axis E: cascade-safe settle vs snooze, idle batch guard, and park blocker copy", () => {
  it("allows snooze while blocking settle and idle batch cleanup when an external descendant is active", () => {
    const activeTab = makeThread("thr_active_focus", "proj_sample0001", "env_checkout", {
      createdAt: 1,
    });
    const rootWithWorkingExt = makeThread(
      "thr_idle_working_ext",
      "proj_sample0001",
      "env_checkout",
      { createdAt: 2 },
    );
    const workingExtChild = makeThread(
      "thr_ext_working",
      "proj_sample0001",
      "env_wt_checkout",
      {
        parentThreadId: rootWithWorkingExt.id,
        indicator: "runtime",
        createdAt: 3,
      },
    );
    const rootWithUnreadExt = makeThread(
      "thr_idle_unread_ext",
      "proj_sample0001",
      "env_checkout",
      { createdAt: 4 },
    );
    const unreadExtChild = makeThread(
      "thr_ext_unread",
      "proj_sample0002",
      "env_api_wt",
      {
        parentThreadId: rootWithUnreadExt.id,
        isUnread: true,
        createdAt: 5,
      },
    );
    const rootWithQuietExt = makeThread(
      "thr_idle_quiet_ext",
      "proj_sample0001",
      "env_checkout",
      { createdAt: 6 },
    );
    const quietExtChild = makeThread(
      "thr_ext_quiet",
      "proj_sample0001",
      "env_wt_notify",
      {
        parentThreadId: rootWithQuietExt.id,
        createdAt: 7,
      },
    );

    const threads = [
      activeTab,
      rootWithWorkingExt,
      workingExtChild,
      rootWithUnreadExt,
      unreadExtChild,
      rootWithQuietExt,
      quietExtChild,
    ];
    const tabs = workspaceTabs(threads, KEY_APP, activeTab.id, INDEX, NOW, {
      projectNames: PROJECT_NAMES,
    });
    const byId = new Map<string, WorkspaceTab>(
      tabs.map((entry) => [entry.thread.id, entry]),
    );

    const workingExtTab = byId.get(rootWithWorkingExt.id);
    const quietExtTab = byId.get(rootWithQuietExt.id);
    assert.ok(workingExtTab && quietExtTab);

    assert.equal(canSnoozeWorkspaceTab(workingExtTab, threadCanPark), true);
    assert.equal(canSettleWorkspaceTab(workingExtTab, threadCanPark), false);
    assert.equal(canParkWorkspaceTab(workingExtTab, threadCanPark), false);

    assert.equal(canSnoozeWorkspaceTab(quietExtTab, threadCanPark), true);
    assert.equal(canSettleWorkspaceTab(quietExtTab, threadCanPark), true);

    // Without canPark: status check excludes working AND unread external children, allowing quiet external child.
    assert.deepEqual(idleSettleableTabIds(tabs, activeTab.id), [
      rootWithQuietExt.id,
    ]);
    // With canPark explicitly rejecting quietExtChild: excludes quietExtTab too.
    assert.deepEqual(
      idleSettleableTabIds(
        tabs,
        activeTab.id,
        (candidate) =>
          threadCanPark(candidate) && candidate.id !== quietExtChild.id,
      ),
      [],
    );
  });

  it("returns exact human-readable blocker details across all precedence tiers", () => {
    const buildTab = (threads: readonly PluginSidebarThread[], rootId: string) => {
      const tab = workspaceTabs(threads, KEY_APP, rootId, INDEX, NOW).find(
        (entry) => entry.thread.id === rootId,
      );
      assert.ok(tab);
      return tab;
    };

    // 1. Pinned root (takes precedence on settle even when working & non-closable)
    const pinnedWorking = buildTab(
      [
        makeThread("thr_pinned", "proj_sample0001", "env_checkout", {
          isPinned: true,
          pinnedAt: 1,
          indicator: "runtime",
        }),
      ],
      "thr_pinned",
    );
    assert.deepEqual(
      explainWorkspaceTabParkBlocker(pinnedWorking, {
        closable: false,
        canPark: threadCanPark,
      }),
      {
        canSettle: false,
        canSnooze: false,
        settleBlockedDetail: "Pinned conversations stay open",
        snoozeBlockedDetail: "Thread is working or waiting",
      },
    );

    // 2. Working root
    const workingRoot = buildTab(
      [
        makeThread("thr_work_root", "proj_sample0001", "env_checkout", {
          hasPendingInteraction: true,
        }),
      ],
      "thr_work_root",
    );
    assert.deepEqual(
      explainWorkspaceTabParkBlocker(workingRoot, {
        closable: true,
        canPark: threadCanPark,
      }),
      {
        canSettle: false,
        canSnooze: false,
        settleBlockedDetail: "Thread is working or waiting",
        snoozeBlockedDetail: "Thread is working or waiting",
      },
    );

    // 3. Working local subthread
    const workingLocal = buildTab(
      [
        makeThread("thr_loc_root", "proj_sample0001", "env_checkout"),
        makeThread("thr_loc_child", "proj_sample0001", "env_checkout", {
          parentThreadId: "thr_loc_root",
          indicator: "runtime",
        }),
      ],
      "thr_loc_root",
    );
    assert.deepEqual(
      explainWorkspaceTabParkBlocker(workingLocal, {
        closable: true,
        canPark: threadCanPark,
      }),
      {
        canSettle: false,
        canSnooze: false,
        settleBlockedDetail: "Active subthread is working or waiting",
        snoozeBlockedDetail: "Active subthread is working or waiting",
      },
    );

    // 4. Working external subthread (snooze allowed, settle blocked with workspace-specific detail)
    const workingExternal = buildTab(
      [
        makeThread("thr_ext_root", "proj_sample0001", "env_checkout"),
        makeThread("thr_ext_busy", "proj_sample0001", "env_wt_checkout", {
          parentThreadId: "thr_ext_root",
          hasPendingInteraction: true,
        }),
      ],
      "thr_ext_root",
    );
    assert.deepEqual(
      explainWorkspaceTabParkBlocker(workingExternal, {
        closable: true,
        canPark: threadCanPark,
      }),
      {
        canSettle: false,
        canSnooze: true,
        settleBlockedDetail:
          "Active subthread in another workspace is working or waiting",
        snoozeBlockedDetail: null,
      },
    );

    // 5. Sole tab (closable: false)
    const soleIdle = buildTab(
      [makeThread("thr_sole_idle", "proj_sample0001", "env_checkout")],
      "thr_sole_idle",
    );
    assert.deepEqual(
      explainWorkspaceTabParkBlocker(soleIdle, {
        closable: false,
        canPark: threadCanPark,
      }),
      {
        canSettle: false,
        canSnooze: true,
        settleBlockedDetail: "Keep at least one conversation open",
        snoozeBlockedDetail: null,
      },
    );

    // 6. All clear
    assert.deepEqual(
      explainWorkspaceTabParkBlocker(soleIdle, {
        closable: true,
        canPark: threadCanPark,
      }),
      {
        canSettle: true,
        canSnooze: true,
        settleBlockedDetail: null,
        snoozeBlockedDetail: null,
      },
    );
  });

  it("R2-P1: blocks cascade settle and idle cleanup across settled/snoozed/archived/hidden bridges when promoted local grandchild is active, waiting-for-input, or focused, while allowing snooze and preserving I1", () => {
    const bridgeKinds = ["settled", "snoozed", "archived", "hidden"] as const;

    for (const kind of bridgeKinds) {
      const activeFocus = makeThread(
        `thr_focus_${kind}`,
        "proj_sample0001",
        "env_checkout",
        { createdAt: 1 },
      );
      const root = makeThread(
        `thr_root_p1_${kind}`,
        "proj_sample0001",
        "env_checkout",
        { createdAt: 2 },
      );
      const bridge = makeThread(
        `thr_bridge_p1_${kind}`,
        "proj_sample0001",
        "env_checkout",
        {
          parentThreadId: root.id,
          createdAt: 3,
          isArchived: kind === "archived" || kind === "settled",
          isHidden: kind === "hidden",
        },
      );
      const grandWorking = makeThread(
        `thr_grand_work_${kind}`,
        "proj_sample0001",
        "env_checkout",
        {
          parentThreadId: bridge.id,
          createdAt: 4,
          indicator: kind === "hidden" ? "waiting-for-input" : "runtime",
        },
      );
      const grandIdle = makeThread(
        `thr_grand_idle_${kind}`,
        "proj_sample0001",
        "env_checkout",
        {
          parentThreadId: bridge.id,
          createdAt: 5,
        },
      );
      const greatChildWaiting = makeThread(
        `thr_great_wait_${kind}`,
        "proj_sample0001",
        "env_checkout",
        {
          parentThreadId: grandIdle.id,
          createdAt: 6,
          indicator: "waiting-for-input",
        },
      );
      const rows = new Map<string, ThreadLifecycleRow>();
      if (kind === "settled") {
        rows.set(bridge.id, {
          threadId: bridge.id,
          settledAt: NOW - 5_000,
          snoozedUntil: null,
          snoozedAt: null,
        });
      } else if (kind === "snoozed") {
        rows.set(bridge.id, {
          threadId: bridge.id,
          settledAt: null,
          snoozedUntil: NOW + 60_000,
          snoozedAt: NOW - 5_000,
        });
      }
      const opts = {
        parkedThreadIds: new Set(rows.keys()),
        shelfFor: makeShelfFor(rows, NOW),
      };

      // Case A: working or waiting-for-input promoted local grandchild blocks settle & idle cleanup, allows snooze, keeps I1 inactive.
      const threadsA = [activeFocus, root, bridge, grandWorking];
      const tabsA = workspaceTabs(threadsA, KEY_APP, activeFocus.id, INDEX, NOW, opts);
      const rootTabA = tabsA.find((entry) => entry.thread.id === root.id);
      assert.ok(rootTabA);
      assert.equal(rootTabA.status.kind, "inactive");
      assert.equal(rootTabA.childCount, 0);
      assert.equal(rootTabA.externalChildCount, 0);
      assert.deepEqual(
        rootTabA.promotedLocalDescendants?.map((entry) => entry.thread.id),
        [grandWorking.id],
      );
      assert.equal(canSnoozeWorkspaceTab(rootTabA, threadCanPark), true);
      assert.equal(canSettleWorkspaceTab(rootTabA, threadCanPark), false);
      assert.equal(canParkWorkspaceTab(rootTabA, threadCanPark), false);
      assert.deepEqual(
        explainWorkspaceTabParkBlocker(rootTabA, {
          closable: true,
          canPark: threadCanPark,
        }),
        {
          canSettle: false,
          canSnooze: true,
          settleBlockedDetail: "Active subthread is working or waiting",
          snoozeBlockedDetail: null,
        },
      );
      assert.deepEqual(idleSettleableTabIds(tabsA, activeFocus.id, threadCanPark), []);

      // Case B: idle promoted local grandchild is focused (activeThreadId === grandIdle.id) -> excludes root from idleSettleableTabIds!
      const threadsFocus = [activeFocus, root, bridge, grandIdle];
      const tabsFocus = workspaceTabs(
        threadsFocus,
        KEY_APP,
        grandIdle.id,
        INDEX,
        NOW,
        opts,
      );
      assert.deepEqual(
        idleSettleableTabIds(tabsFocus, grandIdle.id, threadCanPark),
        [activeFocus.id],
      );

      // Case C: idle promoted local grandchild with a waiting-for-input local great-grandchild blocks settle (even with raw production canPark).
      const threadsDeep = [activeFocus, root, bridge, grandIdle, greatChildWaiting];
      const tabsDeep = workspaceTabs(
        threadsDeep,
        KEY_APP,
        activeFocus.id,
        INDEX,
        NOW,
        opts,
      );
      const rootTabDeep = tabsDeep.find((entry) => entry.thread.id === root.id);
      assert.ok(rootTabDeep);
      assert.deepEqual(
        rootTabDeep.promotedLocalDescendants?.map((entry) => entry.thread.id),
        [grandIdle.id, greatChildWaiting.id],
      );
      assert.equal(canSettleWorkspaceTab(rootTabDeep, threadCanPark), false);
      assert.equal(canSnoozeWorkspaceTab(rootTabDeep, threadCanPark), true);
      assert.equal(
        explainWorkspaceTabParkBlocker(rootTabDeep, {
          closable: true,
          canPark: threadCanPark,
        }).settleBlockedDetail,
        "Active subthread is working or waiting",
      );
      assert.deepEqual(
        idleSettleableTabIds(tabsDeep, activeFocus.id, threadCanPark),
        [],
      );
    }

    // Precedence check: SameWorkspace promotedLocalDescendants beats External blocker, while Pinned beats all.
    const rootPrec = makeThread("thr_prec_root", "proj_sample0001", "env_checkout", {
      createdAt: 1,
    });
    const bridgePrec = makeThread(
      "thr_prec_bridge",
      "proj_sample0001",
      "env_checkout",
      {
        parentThreadId: rootPrec.id,
        isArchived: true,
        createdAt: 2,
      },
    );
    const grandPrec = makeThread("thr_prec_grand", "proj_sample0001", "env_checkout", {
      parentThreadId: bridgePrec.id,
      indicator: "waiting-for-input",
      createdAt: 3,
    });
    const extPrec = makeThread("thr_prec_ext", "proj_sample0001", "env_wt_checkout", {
      parentThreadId: rootPrec.id,
      indicator: "runtime",
      createdAt: 4,
    });
    const precTab = workspaceTabs(
      [rootPrec, bridgePrec, grandPrec, extPrec],
      KEY_APP,
      rootPrec.id,
      INDEX,
      NOW,
    ).find((entry) => entry.thread.id === rootPrec.id);
    assert.ok(precTab);
    assert.equal(
      explainWorkspaceTabParkBlocker(precTab, {
        closable: true,
        canPark: threadCanPark,
      }).settleBlockedDetail,
      "Active subthread is working or waiting",
    );
  });

  it("R2-P2-1: keeps all local children when searching a root title that matches direct external immediateParentTitle", () => {
    const root = makeThread("thr_rel_root", "proj_sample0001", "env_checkout", {
      displayTitle: "Release Plan",
      createdAt: 1,
    });
    const localBackend = makeThread(
      "thr_rel_backend",
      "proj_sample0001",
      "env_checkout",
      {
        parentThreadId: root.id,
        displayTitle: "Backend Task",
        createdAt: 2,
      },
    );
    const externalUi = makeThread(
      "thr_rel_ui",
      "proj_sample0001",
      "env_wt_checkout",
      {
        parentThreadId: root.id,
        displayTitle: "UI Branch",
        createdAt: 3,
      },
    );
    const tabs = workspaceTabs(
      [root, localBackend, externalUi],
      KEY_APP,
      root.id,
      INDEX,
      NOW,
      { projectNames: PROJECT_NAMES },
    );

    const rootSearch = filterWorkspaceTabFamilies(tabs, "release");
    assert.equal(rootSearch.length, 1);
    assert.equal(rootSearch[0]?.matchedSelf, true);
    assert.equal(rootSearch[0]?.forceExpand, false);
    assert.deepEqual(
      rootSearch[0]?.visibleChildren.map((entry) => entry.thread.id),
      [localBackend.id],
    );
    assert.deepEqual(
      rootSearch[0]?.visibleExternalChildren?.map((entry) => entry.thread.id),
      [externalUi.id],
    );

    // Direct match on external displayTitle still filters and force-expands cleanly.
    const extSearch = filterWorkspaceTabFamilies(tabs, "ui branch");
    assert.equal(extSearch.length, 1);
    assert.equal(extSearch[0]?.matchedSelf, false);
    assert.equal(extSearch[0]?.forceExpand, true);
    assert.deepEqual(extSearch[0]?.visibleChildren, []);
    assert.deepEqual(
      extSearch[0]?.visibleExternalChildren?.map((entry) => entry.thread.id),
      [externalUi.id],
    );
  });

  it("R2-P2-2: returns null instead of falling back to adopted Captain when orphanReason is missing", () => {
    const captainMember = {
      captainThreadId: "thr_captain_adopted",
      captainTitle: "Captain Main",
      origin: "adopted" as const,
    };
    const standaloneMissing = makeThread(
      "thr_missing_solo",
      "proj_sample0001",
      "env_checkout",
      {
        parentThreadId: "thr_deleted_parent",
        displayTitle: "Missing Solo",
        createdAt: 1,
      },
    );
    const extUnderMissing = makeThread(
      "thr_missing_ext",
      "proj_sample0001",
      "env_wt_checkout",
      {
        parentThreadId: standaloneMissing.id,
        displayTitle: "Ext Under Missing",
        createdAt: 2,
      },
    );

    // Standalone orphan-child with missing parent -> strictly null.
    const soloTabs = workspaceTabs(
      [standaloneMissing],
      KEY_APP,
      standaloneMissing.id,
      INDEX,
      NOW,
    );
    assert.equal(
      resolveHeaderBackTarget({
        activeFamily: resolveActiveFamily(
          soloTabs,
          [standaloneMissing],
          standaloneMissing.id,
        ),
        activeThreadId: standaloneMissing.id,
        captainMember,
      }),
      null,
    );

    // Compound attached orphan with missing parent (parentThreadId !== null) -> strictly null.
    const compoundThreads = [standaloneMissing, extUnderMissing];
    const compoundTabs = workspaceTabs(
      compoundThreads,
      KEY_APP,
      standaloneMissing.id,
      INDEX,
      NOW,
    );
    const compoundActive = resolveActiveFamily(
      compoundTabs,
      compoundThreads,
      standaloneMissing.id,
    );
    assert.equal(compoundActive.kind, "attached");
    assert.equal(
      resolveHeaderBackTarget({
        activeFamily: compoundActive,
        activeThreadId: standaloneMissing.id,
        captainMember,
      }),
      null,
    );
  });

  it("R2-P3-1: aligns visitExternal parkedThreadIds handling with liveInWorkspace when shelfFor is omitted", () => {
    const root = makeThread("thr_p3_root", "proj_sample0001", "env_checkout", {
      createdAt: 1,
    });
    const parkedArchivedExt = makeThread(
      "thr_p3_parked_ext",
      "proj_sample0001",
      "env_wt_checkout",
      {
        parentThreadId: root.id,
        isArchived: true,
        createdAt: 2,
      },
    );
    const unparkedArchivedExt = makeThread(
      "thr_p3_plain_arch_ext",
      "proj_sample0001",
      "env_wt_notify",
      {
        parentThreadId: root.id,
        isArchived: true,
        createdAt: 3,
      },
    );

    const tabs = workspaceTabs(
      [root, parkedArchivedExt, unparkedArchivedExt],
      KEY_APP,
      root.id,
      INDEX,
      NOW,
      {
        parkedThreadIds: new Set([parkedArchivedExt.id]),
      },
    );
    assert.deepEqual(
      tabs[0]?.externalChildren?.map((entry) => entry.thread.id),
      [parkedArchivedExt.id],
    );
  });

  it("R3: guards cascade settle and idle cleanup for external descendants beneath promoted local roots across local bridges and W1->W2->W1->W2 hops without duplicating externalChildren", () => {
    for (const bridgeKind of ["settled", "snoozed"] as const) {
      const focus = makeThread(
        `thr_r3_focus_${bridgeKind}`,
        "proj_sample0001",
        "env_checkout",
        { createdAt: 1 },
      );
      const root = makeThread(
        `thr_r3_root_${bridgeKind}`,
        "proj_sample0001",
        "env_checkout",
        { createdAt: 2 },
      );
      const mid = makeThread(
        `thr_r3_mid_${bridgeKind}`,
        "proj_sample0001",
        "env_checkout",
        {
          parentThreadId: root.id,
          isArchived: bridgeKind === "settled",
          createdAt: 3,
        },
      );
      const grandLocal = makeThread(
        `thr_r3_grand_${bridgeKind}`,
        "proj_sample0001",
        "env_checkout",
        {
          parentThreadId: mid.id,
          createdAt: 4,
        },
      );
      const extWorking = makeThread(
        `thr_r3_ext_work_${bridgeKind}`,
        "proj_sample0001",
        "env_wt_checkout",
        {
          parentThreadId: grandLocal.id,
          indicator: bridgeKind === "settled" ? "runtime" : "waiting-for-input",
          createdAt: 5,
        },
      );
      const extFocused = makeThread(
        `thr_r3_ext_focus_${bridgeKind}`,
        "proj_sample0001",
        "env_wt_checkout",
        {
          parentThreadId: grandLocal.id,
          createdAt: 6,
        },
      );
      const rows = new Map<string, ThreadLifecycleRow>([
        [
          mid.id,
          bridgeKind === "settled"
            ? {
                threadId: mid.id,
                settledAt: NOW - 5_000,
                snoozedUntil: null,
                snoozedAt: null,
              }
            : {
                threadId: mid.id,
                settledAt: null,
                snoozedUntil: NOW + 60_000,
                snoozedAt: NOW - 5_000,
              },
        ],
      ]);
      const opts = {
        parkedThreadIds: new Set(rows.keys()),
        shelfFor: makeShelfFor(rows, NOW),
      };

      // Case 1: R(W1,idle) -> M(W1,settled/snoozed) -> G(W1,idle) -> E(W2,working/waiting)
      const tabsWorking = workspaceTabs(
        [focus, root, mid, grandLocal, extWorking],
        KEY_APP,
        focus.id,
        INDEX,
        NOW,
        opts,
      );
      const rootTab = tabsWorking.find((entry) => entry.thread.id === root.id);
      const grandTab = tabsWorking.find(
        (entry) => entry.thread.id === grandLocal.id,
      );
      assert.ok(rootTab && grandTab);

      // UI & I1 isolation: E belongs ONLY to G.externalChildren, never duplicated in R.externalChildren.
      assert.equal(rootTab.status.kind, "inactive");
      assert.deepEqual(rootTab.externalChildren, []);
      assert.deepEqual(
        grandTab.externalChildren?.map((entry) => entry.thread.id),
        [extWorking.id],
      );
      assert.deepEqual(
        rootTab.promotedLocalDescendants?.map((entry) => entry.thread.id),
        [grandLocal.id],
      );
      assert.deepEqual(
        rootTab.promotedExternalDescendants?.map((entry) => entry.id),
        [extWorking.id],
      );

      // Settle & idle cleanup blocked on R with external wording; snooze still allowed.
      assert.equal(canSettleWorkspaceTab(rootTab, threadCanPark), false);
      assert.equal(canParkWorkspaceTab(rootTab, threadCanPark), false);
      assert.equal(canSnoozeWorkspaceTab(rootTab, threadCanPark), true);
      assert.deepEqual(
        explainWorkspaceTabParkBlocker(rootTab, {
          closable: true,
          canPark: threadCanPark,
        }),
        {
          canSettle: false,
          canSnooze: true,
          settleBlockedDetail:
            "Active subthread in another workspace is working or waiting",
          snoozeBlockedDetail: null,
        },
      );
      assert.deepEqual(idleSettleableTabIds(tabsWorking, focus.id), []);
      assert.deepEqual(
        idleSettleableTabIds(tabsWorking, focus.id, threadCanPark),
        [],
      );

      // Case 2: R(W1,idle) -> M(W1,settled/snoozed) -> G(W1,idle) -> E(W2,idle & activeThreadId)
      const tabsFocused = workspaceTabs(
        [focus, root, mid, grandLocal, extFocused],
        KEY_APP,
        focus.id,
        INDEX,
        NOW,
        opts,
      );
      assert.deepEqual(
        idleSettleableTabIds(tabsFocused, extFocused.id, threadCanPark),
        [focus.id],
      );
    }

    // Case 3: Alternating cross-workspace bounce R(W1,idle) -> E1(W2,idle) -> G(W1,idle) -> E2(W2,working)
    const bounceFocus = makeThread(
      "thr_r3_bounce_focus",
      "proj_sample0001",
      "env_checkout",
      { createdAt: 1 },
    );
    const bounceRoot = makeThread(
      "thr_r3_bounce_root",
      "proj_sample0001",
      "env_checkout",
      { createdAt: 2 },
    );
    const extHop1 = makeThread(
      "thr_r3_bounce_e1",
      "proj_sample0001",
      "env_wt_checkout",
      {
        parentThreadId: bounceRoot.id,
        createdAt: 3,
      },
    );
    const localBounce = makeThread(
      "thr_r3_bounce_g",
      "proj_sample0001",
      "env_checkout",
      {
        parentThreadId: extHop1.id,
        createdAt: 4,
      },
    );
    const extHop2Working = makeThread(
      "thr_r3_bounce_e2",
      "proj_sample0002",
      "env_api_wt",
      {
        parentThreadId: localBounce.id,
        indicator: "runtime",
        createdAt: 5,
      },
    );
    const bounceTabs = workspaceTabs(
      [bounceFocus, bounceRoot, extHop1, localBounce, extHop2Working],
      KEY_APP,
      bounceFocus.id,
      INDEX,
      NOW,
    );
    const bounceRootTab = bounceTabs.find(
      (entry) => entry.thread.id === bounceRoot.id,
    );
    const bounceGTab = bounceTabs.find(
      (entry) => entry.thread.id === localBounce.id,
    );
    assert.ok(bounceRootTab && bounceGTab);
    assert.deepEqual(
      bounceRootTab.externalChildren?.map((entry) => entry.thread.id),
      [extHop1.id],
    );
    assert.deepEqual(
      bounceGTab.externalChildren?.map((entry) => entry.thread.id),
      [extHop2Working.id],
    );
    assert.deepEqual(
      bounceRootTab.promotedLocalDescendants?.map((entry) => entry.thread.id),
      [localBounce.id],
    );
    assert.deepEqual(
      bounceRootTab.promotedExternalDescendants?.map((entry) => entry.id),
      [extHop2Working.id],
    );
    assert.equal(canSettleWorkspaceTab(bounceRootTab, threadCanPark), false);
    assert.equal(canSnoozeWorkspaceTab(bounceRootTab, threadCanPark), true);
    assert.equal(
      explainWorkspaceTabParkBlocker(bounceRootTab, {
        closable: true,
        canPark: threadCanPark,
      }).settleBlockedDetail,
      "Active subthread in another workspace is working or waiting",
    );
    assert.deepEqual(
      idleSettleableTabIds(bounceTabs, bounceFocus.id, threadCanPark),
      [],
    );
  });
});
