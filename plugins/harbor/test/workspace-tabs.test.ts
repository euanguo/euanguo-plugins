import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  ExperimentalPanelTab,
  PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";

import type { Feature } from "../lib/domain/features.ts";
import type { WorkspaceEnvironmentDescriptor } from "../lib/domain/workspace.ts";
import {
  WORKSPACE_TAB_STRIP_COLLAPSE_WIDTH,
  WORKSPACE_TAB_STRIP_EXPAND_WIDTH,
  canParkWorkspaceTab,
  canPinWorkspaceTab,
  canSettleWorkspaceTab,
  canSnoozeWorkspaceTab,
  countWorkspaceThreads,
  deferSettleUntilOpen,
  familyDescendants,
  featureTitle,
  filterExternalFamilyChildren,
  filterFamilyChildren,
  filterWorkspaceTabFamilies,
  filterWorkspaceTabs,
  findDiffTabKey,
  idleSettleableTabIds,
  isWorkspaceHeaderVisible,
  nextFamilyMember,
  nextWorkspaceTabStripCompact,
  orphanReasonLabel,
  resolveActiveFamily,
  resolveRootInWorkspace,
  shouldShowWorkspaceSearch,
  summarizeAllTabChildren,
  summarizeFamilyChildren,
  siblingWorkspaces,
  tabAfterBulkClose,
  tabAfterClose,
  tabsToClose,
  takePendingSettle,
  totalTabChildCount,
  untitledCloseTarget,
  workspaceChats,
  workspaceSwitchTarget,
  workspaceTabs,
} from "../lib/domain/workspace-tabs.ts";
import { familyStatusPresentation } from "../lib/domain/family-status.ts";
import { testWorkspaceIndex } from "./_workspace-index.ts";

function environment(
  id: string,
  path: string,
  overrides: Partial<WorkspaceEnvironmentDescriptor> = {},
): WorkspaceEnvironmentDescriptor {
  return {
    id,
    projectId: "p1",
    hostId: "host_1",
    path,
    isGitRepo: true,
    isWorktree: false,
    branchName: null,
    name: null,
    providerId: null,
    workspaceDisplayKind: "other",
    ...overrides,
  };
}

function thread(
  id: string,
  environmentId: string | null,
  overrides: Partial<PluginSidebarThread> = {},
): PluginSidebarThread {
  return {
    id,
    projectId: "p1",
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
    createdAt: 1,
    updatedAt: 1,
    lastReadAt: null,
    latestAttentionAt: 1,
    environment:
      environmentId === null
        ? null
        : {
            id: environmentId,
            name: null,
            branchName: null,
            providerId: null,
            workspaceDisplayKind: null,
          },
    host: null,
    href: `/threads/${id}`,
    ...overrides,
  } as unknown as PluginSidebarThread;
}

function childEntry(
  id: string,
  parentId: string,
  kind: Parameters<typeof familyStatusPresentation>[0] = "inactive",
  overrides: Partial<PluginSidebarThread> = {},
) {
  return {
    thread: thread(id, "env_a", { parentThreadId: parentId, ...overrides }),
    status: familyStatusPresentation(kind),
    depth: 1,
  };
}

const FEATURE: Feature = {
  id: "f1",
  name: "Feature One",
  slug: "feature-one",
  state: "active",
  position: 0,
  rootPath: "/work/feature",
  hostId: "host_1",
};

const index = testWorkspaceIndex({
  environments: {
    env_a: environment("env_a", "/work/a"),
    env_b: environment("env_b", "/work/b"),
    env_root: environment("env_root", "/work/feature", {
      projectId: "pf",
      branchName: "feat/x",
    }),
    env_member_a: environment("env_member_a", "/work/feature/repo-a", {
      projectId: "pf",
      isWorktree: true,
      branchName: "feat/x-a",
    }),
    env_member_b: environment("env_member_b", "/work/feature/repo-b", {
      projectId: "pf",
      isWorktree: true,
      branchName: "feat/x-b",
    }),
    env_checkout: environment("env_checkout", "/work/repo", {
      projectId: "p2",
    }),
    env_sibling: environment("env_sibling", "/work/sibling", {
      projectId: "p2",
      isWorktree: true,
      branchName: "feat/sibling",
    }),
  },
  projects: {
    p1: { projectId: "p1", sourcePath: "/work/a", sourceHostId: "host_1" },
    p2: { projectId: "p2", sourcePath: "/work/repo", sourceHostId: "host_1" },
    pf: { projectId: "pf", sourcePath: "/work/feature", sourceHostId: "host_1" },
  },
  features: [FEATURE],
});
const keyA = "ws:host_1:/work/a";
const keyB = "ws:host_1:/work/b";
const keyRoot = "ws:host_1:/work/feature";
const keyMemberA = "ws:host_1:/work/feature/repo-a";
const keyMemberB = "ws:host_1:/work/feature/repo-b";
const keyCheckout = "ws:host_1:/work/repo";

const NOW = 1_000_000;

describe("workspaceChats", () => {
  const threads = [
    thread("later", "env_a", { createdAt: 2 }),
    thread("first", "env_a", { createdAt: 1 }),
    thread("other", "env_b"),
    thread("subagent", "env_a", { parentThreadId: "first" }),
    thread("side-chat", "env_a", { isHidden: true }),
    thread("closed", "env_a", { isArchived: true }),
    thread("no-env", null),
  ];

  it("lists the workspace's visible roots oldest first", () => {
    assert.deepEqual(
      workspaceChats(threads, keyA, "first", index).map((chat) => chat.id),
      ["first", "later"],
    );
  });

  it("locks the root tab when the open thread is a child or hidden side chat", () => {
    assert.deepEqual(
      workspaceChats(threads, keyA, "subagent", index).map((chat) => chat.id),
      ["first", "later"],
    );
    assert.ok(
      workspaceChats(threads, keyA, "side-chat", index).some(
        (chat) => chat.id === "side-chat",
      ),
    );
  });

  it("never shows another workspace, an archived row, or a thread with no workspace", () => {
    const ids = workspaceChats(threads, keyB, "other", index).map(
      (chat) => chat.id,
    );
    assert.deepEqual(ids, ["other"]);
  });
});

describe("family status and child counts on a tab", () => {
  const threads = [
    thread("needs-you-root", "env_a"),
    thread("working-child", "env_a", {
      parentThreadId: "needs-you-root",
      indicator: "runtime",
      createdAt: 2,
    }),
    thread("raised-hand", "env_a", {
      parentThreadId: "working-child",
      hasPendingInteraction: true,
      createdAt: 3,
    }),
    thread("archived-child", "env_a", {
      parentThreadId: "needs-you-root",
      isArchived: true,
    }),
    thread("failed-root", "env_a", { indicator: "unread-error" }),
    thread("unread-root", "env_a", { isUnread: true }),
    thread("quiet-root", "env_a"),
  ];

  it("aggregates the whole family and counts live descendants", () => {
    const tabs = workspaceTabs(threads, keyA, "", index, NOW);
    const byId = new Map(tabs.map((tab) => [tab.thread.id, tab]));
    assert.equal(byId.get("needs-you-root")?.status.kind, "needs-you");
    assert.equal(byId.get("needs-you-root")?.childCount, 2);
    assert.equal(byId.get("failed-root")?.status.kind, "failed");
    assert.equal(byId.get("unread-root")?.status.kind, "unread");
    assert.equal(byId.get("quiet-root")?.status.kind, "inactive");
  });

  it("finds descendants through nested parents, putting newest siblings first", () => {
    assert.deepEqual(
      familyDescendants(threads, "needs-you-root").map((entry) => entry.id),
      ["working-child", "raised-hand"],
    );

    const multiWave = [
      thread("wave-root", "env_a", { createdAt: 1 }),
      thread("wave-0a", "env_a", { parentThreadId: "wave-root", createdAt: 10 }),
      thread("wave-0b", "env_a", { parentThreadId: "wave-root", createdAt: 20 }),
      thread("wave-1a", "env_a", { parentThreadId: "wave-root", createdAt: 30 }),
      thread("wave-0a-leaf-old", "env_a", { parentThreadId: "wave-0a", createdAt: 35 }),
      thread("wave-0a-leaf-new", "env_a", { parentThreadId: "wave-0a", createdAt: 40 }),
    ];
    assert.deepEqual(
      familyDescendants(multiWave, "wave-root").map((entry) => entry.id),
      ["wave-1a", "wave-0b", "wave-0a", "wave-0a-leaf-new", "wave-0a-leaf-old"],
    );
    const waveTab = workspaceTabs(multiWave, keyA, "wave-root", index, NOW).find(
      (tab) => tab.thread.id === "wave-root",
    );
    assert.deepEqual(
      waveTab?.children.map((child) => [child.thread.id, child.depth]),
      [
        ["wave-1a", 1],
        ["wave-0b", 1],
        ["wave-0a", 1],
        ["wave-0a-leaf-new", 2],
        ["wave-0a-leaf-old", 2],
      ],
    );
  });

  it("uses the family presentation vocabulary", () => {
    assert.equal(
      familyStatusPresentation("needs-you").label,
      "Needs you",
    );
  });
});

describe("family-aware workspace tabs", () => {
  const threads = [
    thread("root", "env_a", { createdAt: 1, displayTitle: "Feature root" }),
    thread("child", "env_a", {
      parentThreadId: "root",
      createdAt: 2,
      displayTitle: "Worker",
    }),
    thread("grandchild", "env_a", {
      parentThreadId: "child",
      createdAt: 3,
      displayTitle: "Design note",
    }),
    thread("later-root", "env_a", { createdAt: 4 }),
  ];

  it("never gives a same-workspace child a second flat tab", () => {
    assert.deepEqual(
      workspaceChats(threads, keyA, "child", index).map((chat) => chat.id),
      ["root", "later-root"],
    );
    const tabs = workspaceTabs(threads, keyA, "child", index, NOW);
    assert.deepEqual(
      tabs.map((tab) => tab.thread.id),
      ["later-root", "root"],
    );
    const root = tabs.find((tab) => tab.thread.id === "root");
    assert.ok(root);
    assert.equal(root.childCount, 2);
    assert.deepEqual(
      root.children.map((child) => [child.thread.id, child.depth]),
      [
        ["child", 1],
        ["grandchild", 2],
      ],
    );
  });

  it("resolves a deep child to the root and its immediate parent", () => {
    assert.equal(
      resolveRootInWorkspace(threads, keyA, "grandchild", index)?.id,
      "root",
    );
    const tabs = workspaceTabs(threads, keyA, "grandchild", index, NOW);
    const active = resolveActiveFamily(tabs, threads, "grandchild");
    assert.equal(active.kind, "attached");
    if (active.kind !== "attached") return;
    assert.equal(active.rootTab.thread.id, "root");
    assert.equal(active.activeThread.id, "grandchild");
    assert.equal(active.isChild, true);
    assert.equal(active.parentThread?.id, "child");
    assert.deepEqual(
      active.members.map((member) => member.id),
      ["root", "child", "grandchild"],
    );
  });

  it("keeps self, children and aggregated status distinct", () => {
    const statusThreads = [
      thread("quiet-root", "env_a", { isUnread: true, createdAt: 1 }),
      thread("waiting-child", "env_a", {
        parentThreadId: "quiet-root",
        hasPendingInteraction: true,
        createdAt: 2,
      }),
      thread("working-grandchild", "env_a", {
        parentThreadId: "waiting-child",
        indicator: "runtime",
        createdAt: 3,
      }),
    ];
    const tab = workspaceTabs(statusThreads, keyA, "", index, NOW).find(
      (entry) => entry.thread.id === "quiet-root",
    );
    assert.ok(tab);
    assert.equal(tab.selfStatus.kind, "unread");
    assert.equal(tab.childrenStatus?.kind, "needs-you");
    assert.equal(tab.status.kind, "needs-you");
    assert.equal(tab.children[1]?.status.kind, "working");
  });

  it("keeps stable created-desc order even when a child was read more recently", () => {
    // Under stable `created-desc` ordering, reading a child never reshuffles
    // the tab strip, preventing click-triggered jumps and trailing scroll drift.
    const stableThreads = [
      thread("old-root", "env_a", { createdAt: 1, lastReadAt: 10 }),
      thread("mru-child", "env_a", {
        parentThreadId: "old-root",
        createdAt: 2,
        lastReadAt: 90,
      }),
      thread("middle-root", "env_a", { createdAt: 3, lastReadAt: 50 }),
    ];
    assert.deepEqual(
      workspaceTabs(stableThreads, keyA, "old-root", index, NOW).map(
        (tab) => tab.thread.id,
      ),
      ["middle-root", "old-root"],
    );
  });

  it("matches child titles and force-expands ancestors in family search", () => {
    const tabs = workspaceTabs(threads, keyA, "", index, NOW);
    const matches = filterWorkspaceTabFamilies(tabs, "design note");
    assert.deepEqual(
      matches.map((match) => match.tab.thread.id),
      ["root"],
    );
    assert.equal(matches[0]?.matchedSelf, false);
    assert.equal(matches[0]?.forceExpand, true);
    assert.deepEqual(
      matches[0]?.visibleChildren.map((child) => child.thread.id),
      ["child", "grandchild"],
    );
    const rootMatches = filterWorkspaceTabFamilies(tabs, "feature root");
    assert.equal(rootMatches[0]?.matchedSelf, true);
    assert.equal(rootMatches[0]?.visibleChildren.length, 2);

    // Sibling subtree isolation: matching grandB must NOT pull in unrelated childA.
    const multiBranch = [
      thread("root-branch", "env_a", { createdAt: 1, displayTitle: "Root" }),
      thread("child-a", "env_a", { parentThreadId: "root-branch", createdAt: 2, displayTitle: "Alpha" }),
      thread("grand-a", "env_a", { parentThreadId: "child-a", createdAt: 3, displayTitle: "Alpha leaf" }),
      thread("child-b", "env_a", { parentThreadId: "root-branch", createdAt: 4, displayTitle: "Beta" }),
      thread("grand-b", "env_a", { parentThreadId: "child-b", createdAt: 5, displayTitle: "Target needle" }),
    ];
    const branchTabs = workspaceTabs(multiBranch, keyA, "", index, NOW);
    const branchMatches = filterWorkspaceTabFamilies(branchTabs, "target needle");
    assert.deepEqual(
      branchMatches[0]?.visibleChildren.map((child) => child.thread.id),
      ["child-b", "grand-b"],
    );
  });

  it("protects the parent root of the active child from batch settle", () => {
    const settleThreads = [
      thread("family-root", "env_a", { createdAt: 1 }),
      thread("family-child", "env_a", {
        parentThreadId: "family-root",
        createdAt: 2,
      }),
      thread("other-idle", "env_a", { createdAt: 3 }),
      thread("pinned-idle", "env_a", {
        createdAt: 4,
        isPinned: true,
        pinnedAt: 1,
      }),
    ];
    const tabs = workspaceTabs(settleThreads, keyA, "family-root", index, NOW);
    assert.deepEqual(
      idleSettleableTabIds(tabs, "family-child"),
      ["other-idle"],
    );
    assert.deepEqual(
      idleSettleableTabIds(tabs, "family-root"),
      ["other-idle"],
    );
  });

  it("cycles through family members in both directions", () => {
    const members = [
      thread("first-member", "env_a"),
      thread("second-member", "env_a"),
      thread("third-member", "env_a"),
    ];
    assert.equal(
      nextFamilyMember(members, "second-member", "next")?.id,
      "third-member",
    );
    assert.equal(
      nextFamilyMember(members, "third-member", "next")?.id,
      "first-member",
    );
    assert.equal(
      nextFamilyMember(members, "first-member", "prev")?.id,
      "third-member",
    );
    assert.equal(nextFamilyMember([], "first-member", "next"), null);
  });
});

describe("orphan child tabs", () => {
  it("falls back to the child with an external parent for a cross-workspace family", () => {
    const threads = [
      thread("external-parent", "env_b", { createdAt: 1 }),
      thread("cross-child", "env_a", {
        parentThreadId: "external-parent",
        createdAt: 2,
      }),
    ];
    const tabs = workspaceTabs(threads, keyA, "cross-child", index, NOW);
    const tab = tabs.find((entry) => entry.thread.id === "cross-child");
    assert.ok(tab);
    assert.equal(tab.isOrphanFallback, true);
    const family = resolveActiveFamily(tabs, threads, "cross-child");
    assert.equal(family.kind, "orphan-child");
    if (family.kind !== "orphan-child") return;
    assert.equal(family.externalParent?.id, "external-parent");
    assert.equal(family.reason, "cross-workspace");
  });

  it("names archived and missing parents accurately", () => {
    const threads = [
      thread("archived-parent", "env_a", { isArchived: true }),
      thread("archived-child", "env_a", { parentThreadId: "archived-parent" }),
      thread("missing-child", "env_a", { parentThreadId: "gone" }),
    ];
    const archivedTabs = workspaceTabs(threads, keyA, "archived-child", index, NOW);
    const archived = resolveActiveFamily(
      archivedTabs,
      threads,
      "archived-child",
    );
    assert.equal(archived.kind, "orphan-child");
    if (archived.kind === "orphan-child") {
      assert.equal(archived.externalParent?.id, "archived-parent");
      assert.equal(archived.reason, "archived");
    }

    const missingTabs = workspaceTabs(threads, keyA, "missing-child", index, NOW);
    const missing = resolveActiveFamily(
      missingTabs,
      threads,
      "missing-child",
    );
    assert.equal(missing.kind, "orphan-child");
    if (missing.kind === "orphan-child") {
      assert.equal(missing.externalParent, null);
      assert.equal(missing.reason, "missing");
    }
  });
});

describe("a workspace with 44 conversations", () => {
  const threads = Array.from({ length: 44 }, (_, index) =>
    thread(`conversation-${String(index).padStart(2, "0")}`, "env_a", {
      createdAt: index + 1,
      title: `Conversation ${String(index).padStart(2, "0")}`,
      displayTitle: `Conversation ${String(index).padStart(2, "0")}`,
    }),
  );

  it("keeps every conversation, newest created first", () => {
    const tabs = workspaceTabs(threads, keyA, "", index, NOW);
    assert.equal(tabs.length, 44);
    assert.equal(tabs[0]?.thread.id, "conversation-43");
    assert.equal(tabs[43]?.thread.id, "conversation-00");
  });

  it("grows a search field only past eight rows", () => {
    assert.equal(shouldShowWorkspaceSearch(8), false);
    assert.equal(shouldShowWorkspaceSearch(9), true);
    assert.equal(shouldShowWorkspaceSearch(44), true);
  });

  it("filters the dropdown by title and keeps the strip's order", () => {
    const tabs = workspaceTabs(threads, keyA, "", index, NOW);
    assert.deepEqual(
      filterWorkspaceTabs(tabs, "  conversation 4 ").map(
        (tab) => tab.thread.id,
      ),
      [
        "conversation-43",
        "conversation-42",
        "conversation-41",
        "conversation-40",
      ],
    );
    assert.equal(filterWorkspaceTabs(tabs, "nothing").length, 0);
    assert.equal(filterWorkspaceTabs(tabs, "").length, 44);
  });
});

describe("the strip's order", () => {
  it("puts pinned conversations first in bb's pin order", () => {
    const threads = [
      thread("newest", "env_a", { createdAt: 4, lastReadAt: 10 }),
      thread("oldest", "env_a", { createdAt: 1, lastReadAt: 1 }),
      thread("pinned-late", "env_a", {
        createdAt: 2,
        isPinned: true,
        pinnedAt: 5,
        pinSortKey: "b",
      }),
      thread("pinned-early", "env_a", {
        createdAt: 3,
        isPinned: true,
        pinnedAt: 4,
        pinSortKey: "a",
      }),
    ];
    assert.deepEqual(
      workspaceTabs(threads, keyA, "", index, 1_000).map((tab) => tab.thread.id),
      ["pinned-early", "pinned-late", "newest", "oldest"],
    );
  });

  it("keeps unpinned tabs in stable created-desc order regardless of lastReadAt", () => {
    // Clicking or reading an older tab must never jump it ahead of newer tabs.
    const threads = [
      thread("read-long-ago", "env_a", { createdAt: 1, lastReadAt: 5 }),
      thread("never-opened", "env_a", { createdAt: 30 }),
      thread("read-just-now", "env_a", { createdAt: 2, lastReadAt: 40 }),
      thread("read-mid", "env_a", { createdAt: 3, lastReadAt: 20 }),
    ];
    assert.deepEqual(
      workspaceTabs(threads, keyA, "", index, 1_000).map((tab) => tab.thread.id),
      ["never-opened", "read-mid", "read-just-now", "read-long-ago"],
    );
  });
});

describe("tabAfterClose", () => {
  const chats = [thread("a", "env_a"), thread("b", "env_a"), thread("c", "env_a")];

  it("selects the tab to the right, then the left", () => {
    assert.equal(tabAfterClose(chats, "b")?.id, "c");
    assert.equal(tabAfterClose(chats, "c")?.id, "b");
    const firstChat = chats[0];
    assert.ok(firstChat);
    assert.equal(tabAfterClose([firstChat], "a"), null);
  });
});

describe("closing a run of tabs", () => {
  const chats = [
    thread("pinned", "env_a", { createdAt: 1, isPinned: true, pinnedAt: 1 }),
    thread("a", "env_a", { createdAt: 2 }),
    thread("b", "env_a", { createdAt: 3 }),
    thread("c", "env_a", { createdAt: 4 }),
  ];

  it("closes every unpinned tab but the anchor", () => {
    assert.deepEqual(
      tabsToClose(chats, "b", "others").map((chat) => chat.id),
      ["a", "c"],
    );
  });

  it("closes one side, and never a pinned tab", () => {
    assert.deepEqual(
      tabsToClose(chats, "c", "left").map((chat) => chat.id),
      ["a", "b"],
      "the pinned tab at the left edge stays",
    );
    assert.deepEqual(
      tabsToClose(chats, "a", "right").map((chat) => chat.id),
      ["b", "c"],
    );
    assert.deepEqual(tabsToClose(chats, "c", "right"), []);
  });

  it("never closes unparkable tabs when parkableIds excludes them", () => {
    const parkable = new Set(["a", "b"]);
    assert.deepEqual(
      tabsToClose(chats, "b", "others", parkable).map((chat) => chat.id),
      ["a"],
    );
    assert.deepEqual(
      tabsToClose(chats, "a", "right", parkable).map((chat) => chat.id),
      ["b"],
    );
  });

  it("leaves the pane alone when the open tab survives", () => {
    assert.equal(tabAfterBulkClose(chats, new Set(["a", "c"]), "b"), null);
  });

  it("moves to the right neighbour, then the left, when the open tab closes", () => {
    assert.equal(tabAfterBulkClose(chats, new Set(["c"]), "c")?.id, "b");
    assert.equal(tabAfterBulkClose(chats, new Set(["a", "b", "c"]), "c")?.id, "pinned");
    assert.equal(tabAfterBulkClose(chats, new Set(["a", "b", "c"]), "a")?.id, "pinned");
  });
});

describe("the settle handoff", () => {
  it("fires only for the pair that navigated, and only inside its window", () => {
    deferSettleUntilOpen("closed", "next", 1_000);
    assert.equal(takePendingSettle("closed", "another", 1_100), false);
    assert.equal(takePendingSettle("closed", "next", 1_100), true);
    assert.equal(takePendingSettle("closed", "next", 1_100), false);

    deferSettleUntilOpen("closed", "next", 1_000);
    assert.equal(takePendingSettle("closed", "next", 7_000), false);
  });
});

describe("sibling workspaces and where choosing one goes", () => {
  const root = index.byKey.get(keyRoot);
  const memberA = index.byKey.get(keyMemberA);
  const checkout = index.byKey.get(keyCheckout);
  if (root === undefined || memberA === undefined || checkout === undefined) {
    throw new Error("expected workspace fixtures");
  }

  it("names a feature root and its members with the feature's name", () => {
    assert.equal(featureTitle(memberA, index), "Feature One");
    assert.equal(featureTitle(root, index), "Feature One");
  });

  it("names a feature member whose feature folder never ran anything", () => {
    const rootless = testWorkspaceIndex({
      environments: {
        env_member_a: environment("env_member_a", "/work/feature/repo-a", {
          projectId: "pf",
          isWorktree: true,
          branchName: "feat/x-a",
        }),
      },
      projects: {
        pf: { projectId: "pf", sourcePath: "/work/feature", sourceHostId: "host_1" },
      },
      features: [FEATURE],
    });
    const member = rootless.byKey.get(keyMemberA);
    assert.ok(member);
    assert.equal(member.featureId, "f1");
    assert.equal(member.parentKey, null);
    assert.equal(featureTitle(member, rootless), "Feature One");
  });

  it("lists the other workspaces of the same feature, root first", () => {
    assert.deepEqual(
      siblingWorkspaces(memberA, index).map((workspace) => workspace.key),
      [keyRoot, keyMemberB],
    );
  });

  it("lists the other workspaces of the same project outside a feature", () => {
    assert.deepEqual(
      siblingWorkspaces(checkout, index).map((workspace) => workspace.label),
      ["feat/sibling"],
    );
  });

  it("opens the last active conversation when it is still visible", () => {
    const workspace = index.byKey.get(keyA);
    assert.ok(workspace);
    const threads = [
      thread("old", "env_a", { createdAt: 1 }),
      thread("recent", "env_a", { createdAt: 2 }),
    ];
    assert.deepEqual(
      workspaceSwitchTarget(workspace, threads, index, "recent"),
      { kind: "thread", threadId: "recent" },
    );
  });

  it("falls back to the newest visible conversation (tabs[0])", () => {
    // Unified landing contract matches the strip's left-most `created-desc` tab
    // instead of jumping to the oldest tail conversation.
    const workspace = index.byKey.get(keyA);
    assert.ok(workspace);
    const threads = [
      thread("newest", "env_a", { createdAt: 2 }),
      thread("oldest", "env_a", { createdAt: 1 }),
    ];
    assert.deepEqual(
      workspaceSwitchTarget(workspace, threads, index, "archived-elsewhere"),
      { kind: "thread", threadId: "newest" },
    );
  });

  it("opens a new conversation when nothing is left", () => {
    const workspace = index.byKey.get(keyA);
    assert.ok(workspace);
    assert.deepEqual(workspaceSwitchTarget(workspace, [], index, null), {
      kind: "new-chat",
      environmentId: "env_a",
    });
  });

  it("closing Untitled returns to the last active, else the newest", () => {
    const workspace = index.byKey.get(keyA);
    assert.ok(workspace);
    const threads = [
      thread("old", "env_a", { createdAt: 1 }),
      thread("new", "env_a", { createdAt: 2 }),
    ];
    assert.equal(untitledCloseTarget(workspace, threads, index, "old"), "old");
    assert.equal(untitledCloseTarget(workspace, threads, index, "gone"), "new");
    assert.equal(untitledCloseTarget(workspace, [], index, null), null);
  });

  it("opens a new conversation for a workspace whose only route is the composer", () => {
    const unseen = index.byKey.get(keyMemberB);
    assert.ok(unseen);
    assert.deepEqual(workspaceSwitchTarget(unseen, [], index, null), {
      kind: "new-chat",
      environmentId: "env_member_b",
    });
  });
});

describe("findDiffTabKey", () => {
  it("finds the Git plugin's diff tab", () => {
    const tabs: ExperimentalPanelTab[] = [
      {
        key: "plugin-fixed:bb--git:diff",
        title: "Diff",
        status: null,
        closable: false,
        detail: {
          kind: "plugin",
          pluginId: "bb--git",
          tab: {
            id: "diff",
            context: { kind: "thread" },
            availability: "fixed",
          },
          params: null,
        },
      },
    ];
    assert.equal(tabAfterClose([], "x"), null);
    assert.equal(findDiffTabKey(tabs), "plugin-fixed:bb--git:diff");
    assert.equal(findDiffTabKey([]), null);
  });
});

describe("nextWorkspaceTabStripCompact", () => {
  it("collapses below collapse width and expands back at or above expand width", () => {
    assert.equal(nextWorkspaceTabStripCompact(false, 800), false);
    assert.equal(
      nextWorkspaceTabStripCompact(false, WORKSPACE_TAB_STRIP_COLLAPSE_WIDTH),
      false,
    );
    assert.equal(
      nextWorkspaceTabStripCompact(
        false,
        WORKSPACE_TAB_STRIP_COLLAPSE_WIDTH - 1,
      ),
      true,
    );
    assert.equal(
      nextWorkspaceTabStripCompact(true, WORKSPACE_TAB_STRIP_EXPAND_WIDTH),
      false,
    );
  });

  it("holds the current layout inside the hysteresis band", () => {
    const mid = Math.floor(
      (WORKSPACE_TAB_STRIP_COLLAPSE_WIDTH + WORKSPACE_TAB_STRIP_EXPAND_WIDTH) /
        2,
    );
    assert.equal(nextWorkspaceTabStripCompact(false, mid), false);
    assert.equal(nextWorkspaceTabStripCompact(true, mid), true);
    assert.equal(
      nextWorkspaceTabStripCompact(true, WORKSPACE_TAB_STRIP_EXPAND_WIDTH - 1),
      true,
    );
  });

  it("ignores non-positive or non-finite container widths", () => {
    assert.equal(nextWorkspaceTabStripCompact(false, 0), false);
    assert.equal(nextWorkspaceTabStripCompact(true, 0), true);
    assert.equal(nextWorkspaceTabStripCompact(true, -12), true);
    assert.equal(nextWorkspaceTabStripCompact(false, Number.NaN), false);
    assert.equal(nextWorkspaceTabStripCompact(true, Number.POSITIVE_INFINITY), true);
  });

  it("supports repeated shrink and restore cycles", () => {
    let compact = false;
    compact = nextWorkspaceTabStripCompact(compact, 800);
    assert.equal(compact, false);
    compact = nextWorkspaceTabStripCompact(compact, 480);
    assert.equal(compact, true);
    compact = nextWorkspaceTabStripCompact(compact, 800);
    assert.equal(compact, false);
    compact = nextWorkspaceTabStripCompact(compact, 450);
    assert.equal(compact, true);
    compact = nextWorkspaceTabStripCompact(compact, 640);
    assert.equal(compact, false);
  });
});

describe("isWorkspaceHeaderVisible", () => {
  it("gates header visibility and composer family-segment fallback consistently", () => {
    assert.equal(
      isWorkspaceHeaderVisible({
        headerTabsMode: "auto",
        sidebarMode: "workspaces",
        hasWorkspace: true,
      }),
      true,
    );
    assert.equal(
      isWorkspaceHeaderVisible({
        headerTabsMode: "auto",
        sidebarMode: "threads",
        hasWorkspace: true,
      }),
      false,
    );
    assert.equal(
      isWorkspaceHeaderVisible({
        headerTabsMode: "always",
        sidebarMode: "threads",
        hasWorkspace: true,
      }),
      true,
    );
    assert.equal(
      isWorkspaceHeaderVisible({
        headerTabsMode: "off",
        sidebarMode: "workspaces",
        hasWorkspace: true,
      }),
      false,
    );
    assert.equal(
      isWorkspaceHeaderVisible({
        headerTabsMode: "always",
        sidebarMode: "workspaces",
        hasWorkspace: false,
      }),
      false,
    );
  });
});

describe("large family menu helpers", () => {
  it("summarizes only the alert and working descendants", () => {
    const children = [
      childEntry("c1", "root", "failed"),
      childEntry("c2", "root", "needs-you"),
      childEntry("c3", "root", "working"),
      childEntry("c4", "root", "unread"),
      childEntry("c5", "root", "working"),
      childEntry("c6", "root", "stale"),
    ];
    assert.deepEqual(summarizeFamilyChildren(children), {
      failed: 1,
      needsYou: 1,
      working: 2,
      unread: 1,
    });
    assert.deepEqual(summarizeFamilyChildren([]), {
      failed: 0,
      needsYou: 0,
      working: 0,
      unread: 0,
    });
  });

  it("counts children as workspace threads for the search threshold", () => {
    const tabs = [
      { childCount: 30 },
      { childCount: 0 },
    ] as unknown as Parameters<typeof countWorkspaceThreads>[0];
    assert.equal(countWorkspaceThreads(tabs), 32);
    assert.equal(shouldShowWorkspaceSearch(countWorkspaceThreads(tabs)), true);
    assert.equal(countWorkspaceThreads([]), 0);
  });

  it("filters a family by title without leaking a sibling subtree", () => {
    const children = [
      childEntry("child-a", "root", "inactive", { displayTitle: "Alpha" }),
      childEntry("grand-a", "child-a", "inactive", { displayTitle: "Alpha leaf" }),
      childEntry("child-b", "root", "inactive", { displayTitle: "Beta" }),
      childEntry("grand-b", "child-b", "inactive", { displayTitle: "Target needle" }),
    ];
    assert.deepEqual(
      filterFamilyChildren(children, "  TARGET needle ").map(
        (child) => child.thread.id,
      ),
      ["child-b", "grand-b"],
    );
    assert.equal(filterFamilyChildren(children, "").length, 4);
    assert.equal(filterFamilyChildren(children, "nothing").length, 0);
  });

  it("tracks immediate parent lineage, combined child counts, and external family search", () => {
    const crossThreads = [
      thread("thr_root", "env_a", { createdAt: 1, displayTitle: "Root plan" }),
      thread("thr_local", "env_a", {
        parentThreadId: "thr_root",
        createdAt: 2,
        displayTitle: "Local backend",
        indicator: "runtime",
      }),
      thread("thr_ext_wt", "env_b", {
        parentThreadId: "thr_local",
        createdAt: 3,
        displayTitle: "Cross worktree UI",
        hasPendingInteraction: true,
      }),
      thread("thr_ext_proj", "env_checkout", {
        projectId: "p2",
        parentThreadId: "thr_root",
        createdAt: 4,
        displayTitle: "SDK contract",
        indicator: "unread-error",
      }),
    ];
    const tabs = workspaceTabs(crossThreads, keyA, "thr_root", index, NOW, {
      projectNames: new Map([
        ["p1", "acme-app"],
        ["p2", "acme-sdk"],
      ]),
    });
    const rootTab = tabs.find((entry) => entry.thread.id === "thr_root");
    assert.ok(rootTab);
    assert.equal(rootTab.childCount, 1);
    assert.equal(rootTab.externalChildCount, 2);
    assert.equal(rootTab.totalChildCount, 3);
    assert.equal(totalTabChildCount(rootTab), 3);
    assert.equal(countWorkspaceThreads(tabs), 4);
    assert.equal(rootTab.children[0]?.immediateParentId, "thr_root");
    assert.equal(rootTab.children[0]?.immediateParentTitle, "Root plan");

    // I1 strict isolation: tab.status sees only local root+localChild (working),
    // while allChildrenStatus sees the failed cross-project descendant.
    assert.equal(rootTab.status.kind, "working");
    assert.equal(rootTab.childrenStatus?.kind, "working");
    assert.equal(rootTab.externalChildrenStatus?.kind, "failed");
    assert.equal(rootTab.allChildrenStatus?.kind, "failed");

    assert.deepEqual(summarizeFamilyChildren(rootTab.children), {
      failed: 0,
      needsYou: 0,
      working: 1,
      unread: 0,
    });
    assert.deepEqual(summarizeAllTabChildren(rootTab), {
      failed: 1,
      needsYou: 1,
      working: 1,
      unread: 0,
    });

    const extOnly = filterExternalFamilyChildren(
      rootTab.externalChildren ?? [],
      "acme-sdk",
    );
    assert.deepEqual(
      extOnly.map((entry) => entry.thread.id),
      ["thr_ext_proj"],
    );

    const familyMatches = filterWorkspaceTabFamilies(tabs, "cross worktree");
    assert.equal(familyMatches.length, 1);
    assert.equal(familyMatches[0]?.forceExpand, true);
    assert.deepEqual(
      familyMatches[0]?.visibleChildren.map((entry) => entry.thread.id),
      ["thr_local"],
    );
    assert.deepEqual(
      familyMatches[0]?.visibleExternalChildren?.map((entry) => entry.thread.id),
      ["thr_ext_wt"],
    );

    const canPark = (candidate: PluginSidebarThread) =>
      !candidate.hasPendingInteraction && candidate.indicator !== "runtime";
    const quietRootWithBusyExt = workspaceTabs(
      [
        thread("thr_q_root", "env_a", { createdAt: 1 }),
        thread("thr_q_ext", "env_b", {
          parentThreadId: "thr_q_root",
          createdAt: 2,
          indicator: "runtime",
        }),
      ],
      keyA,
      "",
      index,
      NOW,
    )[0];
    assert.ok(quietRootWithBusyExt);
    assert.equal(canSnoozeWorkspaceTab(quietRootWithBusyExt, canPark), true);
    assert.equal(canSettleWorkspaceTab(quietRootWithBusyExt, canPark), false);
    assert.equal(canParkWorkspaceTab(quietRootWithBusyExt, canPark), false);
    assert.equal(canPinWorkspaceTab(quietRootWithBusyExt), true);
    assert.equal(orphanReasonLabel("cross-workspace"), "another workspace");
    assert.equal(orphanReasonLabel("cross-project"), "another project");
    assert.equal(orphanReasonLabel(null), "missing");
  });
});
