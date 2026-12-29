import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

import { buildInboxView } from "../lib/domain/inbox-view.ts";
import type { ThreadFamily } from "../lib/domain/inbox.ts";
import { rollupThreads } from "../lib/domain/rollup.ts";
import {
  describeDiffDisplay,
  workspaceLastActiveAt,
  type WorkspaceEnvironmentDescriptor,
} from "../lib/domain/workspace.ts";
import type { Workspace } from "../lib/domain/workspace-index.ts";
import { personalWorkspaceKey } from "../lib/domain/workspace-key.ts";
import { workspaceTabs } from "../lib/domain/workspace-tabs.ts";
import {
  hasWorkspaceCardSecondLine,
  workspaceGlyphKind,
  workspaceNewThreadAction,
  workspaceOpenTarget,
  workspaceTypeIcon,
} from "../lib/domain/workspace-view.ts";
import { testWorkspaceIndex } from "./_workspace-index.ts";

function thread(
  id: string,
  createdAt: number,
  overrides: Partial<PluginSidebarThread> = {},
): PluginSidebarThread {
  return {
    id,
    title: id,
    titleFallback: null,
    createdAt,
    updatedAt: createdAt,
    indicator: "none",
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0 },
    isUnread: false,
    hasPendingInteraction: false,
    latestAttentionAt: createdAt,
    isPinned: false,
    parentThreadId: null,
    children: [],
    environment: null,
    host: null,
    ...overrides,
  } as unknown as PluginSidebarThread;
}

const family = (root: PluginSidebarThread): ThreadFamily => ({ root, children: [] });

/** A conversation running in one environment, which is what gives it a workspace. */
const inEnvironment = (environmentId: string) =>
  ({ id: environmentId, name: null, branchName: null, providerId: null, workspaceDisplayKind: null }) as PluginSidebarThread["environment"];

function environment(id: string, path: string, projectId = "proj_a"): WorkspaceEnvironmentDescriptor {
  return {
    id,
    projectId,
    hostId: "host_a",
    path,
    isGitRepo: true,
    isWorktree: true,
    branchName: null,
    name: null,
    providerId: null,
    workspaceDisplayKind: "unmanaged-worktree",
  };
}

describe("where a click on a workspace row goes", () => {
  const families = [
    family(thread("old", 10)),
    family(thread("new", 30)),
    family(thread("middle", 20)),
  ];

  it("opens the conversation that failed, whatever was last open", () => {
    const failed = family(thread("broken", 5, { indicator: "unread-error" }));
    const target = workspaceOpenTarget({
      rollup: rollupThreads([failed.root, ...families.map((item) => item.root)], 1_000),
      families: [failed, ...families],
      lastActiveThreadId: "new",
    });
    assert.deepEqual(target, { kind: "thread", threadId: "broken" });
  });

  it("opens the conversation waiting for the user, ahead of the last one", () => {
    const waiting = family(
      thread("asking", 1, { indicator: "waiting-for-input" }),
    );
    const target = workspaceOpenTarget({
      rollup: rollupThreads([waiting.root], 1_000),
      families: [waiting, ...families],
      lastActiveThreadId: "new",
    });
    assert.equal(target.kind === "thread" && target.threadId, "asking");
  });

  it("opens the conversation last looked at, while it is still here", () => {
    const target = workspaceOpenTarget({
      rollup: rollupThreads(families.map((item) => item.root), 1_000),
      families,
      lastActiveThreadId: "middle",
    });
    assert.deepEqual(target, { kind: "thread", threadId: "middle" });
  });

  it("opens the newest conversation when nothing was remembered", () => {
    // Unified landing contract matches the strip's `created-desc` front slot
    // instead of jumping to the oldest tail conversation.
    const target = workspaceOpenTarget({
      rollup: rollupThreads(families.map((item) => item.root), 1_000),
      families,
      lastActiveThreadId: null,
    });
    assert.deepEqual(target, { kind: "thread", threadId: "new" });
  });

  it("ignores a remembered conversation that has left the workspace", () => {
    const target = workspaceOpenTarget({
      rollup: rollupThreads(families.map((item) => item.root), 1_000),
      families,
      lastActiveThreadId: "gone",
    });
    assert.deepEqual(target, { kind: "thread", threadId: "new" });
  });

  it("asks for a new conversation in a workspace with nothing in it", () => {
    assert.deepEqual(
      workspaceOpenTarget({
        rollup: rollupThreads([], 1_000),
        families: [],
        lastActiveThreadId: null,
      }),
      { kind: "new-chat" },
    );
  });
});

describe("starting a new conversation from a workspace row", () => {
  type NewThreadWorkspace = Pick<
    Workspace,
    "canonicalEnvironmentId" | "unseen" | "path" | "hostId"
  >;
  const workspace = (
    overrides: Partial<NewThreadWorkspace> = {},
  ): NewThreadWorkspace => ({
    canonicalEnvironmentId: "env_a",
    unseen: false,
    path: "/work/a",
    hostId: "host_a",
    ...overrides,
  });

  it("opens the canonical environment when one exists", () => {
    assert.deepEqual(workspaceNewThreadAction(workspace()), {
      kind: "open-environment",
      environmentId: "env_a",
    });
  });

  it("activates an unseen worktree before using its path directly", () => {
    assert.deepEqual(
      workspaceNewThreadAction(
        workspace({
          canonicalEnvironmentId: null,
          unseen: true,
        }),
      ),
      { kind: "activate-orphan" },
    );
  });

  it("seeds the composer for an environment-less feature member with a host path", () => {
    assert.deepEqual(
      workspaceNewThreadAction(
        workspace({
          canonicalEnvironmentId: null,
          unseen: false,
        }),
      ),
      { kind: "seed-workspace" },
    );
  });

  it("disables the action only when no environment or host path can be used", () => {
    assert.deepEqual(
      workspaceNewThreadAction(
        workspace({
          canonicalEnvironmentId: null,
          path: null,
        }),
      ),
      { kind: "unavailable" },
    );
    assert.deepEqual(
      workspaceNewThreadAction(
        workspace({
          canonicalEnvironmentId: null,
          hostId: null,
        }),
      ),
      { kind: "unavailable" },
    );
  });
});

describe("a workspace row's leading glyph", () => {
  it("puts the threads' state first, then the pull request, then the type", () => {
    assert.equal(workspaceGlyphKind({ rollupKind: "failed", hasPullRequest: true }), "status");
    assert.equal(workspaceGlyphKind({ rollupKind: "needs-you", hasPullRequest: false }), "status");
    assert.equal(workspaceGlyphKind({ rollupKind: "working", hasPullRequest: false }), "status");
    assert.equal(workspaceGlyphKind({ rollupKind: "unread", hasPullRequest: false }), "status");
    assert.equal(workspaceGlyphKind({ rollupKind: "inactive", hasPullRequest: true }), "pull-request");
    assert.equal(workspaceGlyphKind({ rollupKind: "stale", hasPullRequest: false }), "type");
    assert.equal(
      workspaceGlyphKind({ rollupKind: "failed", hasPullRequest: true, showStatus: false }),
      "pull-request",
    );
    assert.equal(
      workspaceGlyphKind({ rollupKind: "working", hasPullRequest: false, showStatus: false }),
      "type",
    );
  });

  it("collapses empty two-line cards and computes shared last-active timestamp", () => {
    const empty = {
      showBranchDetail: false,
      showConflict: false,
      showHost: false,
      showThreadCount: false,
      showPullRequest: false,
      showDiff: false,
      showLastActive: false,
    };
    assert.equal(hasWorkspaceCardSecondLine(empty), false);
    for (const key of Object.keys(empty) as (keyof typeof empty)[]) {
      assert.equal(hasWorkspaceCardSecondLine({ ...empty, [key]: true }), true);
    }

    assert.equal(workspaceLastActiveAt(null, null), null);
    assert.equal(workspaceLastActiveAt(null, 50), 50);
    assert.equal(workspaceLastActiveAt(80, null), 80);
    assert.equal(workspaceLastActiveAt(80, 120), 120);
    assert.equal(workspaceLastActiveAt(200, 120), 200);
  });

  it("formats uncommitted diff counts across full, compact, major-only, and dot modes", () => {
    assert.equal(describeDiffDisplay(null, "full"), null);
    assert.equal(describeDiffDisplay({ insertions: 0, deletions: 0 }, "full"), null);
    assert.equal(describeDiffDisplay({ insertions: 0, deletions: 0 }, "dot"), null);

    assert.deepEqual(describeDiffDisplay({ insertions: 1200, deletions: 34 }, "full"), {
      kind: "full",
      insertionsText: "+1.2k",
      deletionsText: "-34",
      tooltip: "Uncommitted changes: +1200 -34",
    });
    assert.deepEqual(describeDiffDisplay({ insertions: 18, deletions: 0 }, "full"), {
      kind: "full",
      insertionsText: "+18",
      deletionsText: null,
      tooltip: "Uncommitted changes: +18 -0",
    });
    assert.deepEqual(describeDiffDisplay({ insertions: 18, deletions: 0 }, "compact"), {
      kind: "compact",
      text: "+18",
      tone: "add",
      tooltip: "Uncommitted changes: +18 -0",
    });
    assert.deepEqual(describeDiffDisplay({ insertions: 0, deletions: 9 }, "compact"), {
      kind: "compact",
      text: "-9",
      tone: "del",
      tooltip: "Uncommitted changes: +0 -9",
    });
    assert.deepEqual(describeDiffDisplay({ insertions: 20, deletions: 29 }, "compact"), {
      kind: "compact",
      text: "±49",
      tone: "mixed",
      tooltip: "Uncommitted changes: +20 -29",
    });
    assert.equal(describeDiffDisplay({ insertions: 20, deletions: 29 }, "major-only"), null);
    assert.deepEqual(describeDiffDisplay({ insertions: 20, deletions: 30 }, "major-only"), {
      kind: "compact",
      text: "±50",
      tone: "mixed",
      tooltip: "Uncommitted changes: +20 -30",
    });
    assert.deepEqual(describeDiffDisplay({ insertions: 5, deletions: 1 }, "dot"), {
      kind: "dot",
      tooltip: "Uncommitted changes: +5 -1",
    });
  });

  it("tells a checkout, a worktree, a feature folder and a person apart", () => {
    assert.equal(workspaceTypeIcon({ kind: "project-checkout", featureId: null, parentKey: null }), "Folder");
    assert.equal(workspaceTypeIcon({ kind: "git-worktree", featureId: null, parentKey: null }), "GitBranch");
    assert.equal(
      workspaceTypeIcon({ kind: "git-worktree", featureId: "f1", parentKey: null }),
      "FolderGit",
    );
    assert.equal(workspaceTypeIcon({ kind: "personal", featureId: null, parentKey: null }), "MessageSquare");
  });
});

describe("personal workspaces unified with normal workspaces", () => {
  it("groups personal-workspace conversations into one workspace node and header tab strip", () => {
    const personalEnv = (id: string, path: string): WorkspaceEnvironmentDescriptor => ({
      id,
      projectId: "proj_personal",
      hostId: "host_a",
      path,
      isGitRepo: false,
      isWorktree: false,
      branchName: null,
      name: null,
      providerId: "personal-workspace",
      workspaceDisplayKind: "other",
    });
    const paths = {
      environments: {
        env_p1: personalEnv("env_p1", "/home/u/.bb/plugins/environment-personal-workspace/host-data/workspaces/thr_1"),
        env_p2: personalEnv("env_p2", "/home/u/.bb/plugins/environment-personal-workspace/host-data/workspaces/thr_2"),
      },
      projects: {},
    };
    const workspaceIndex = testWorkspaceIndex({ environments: paths.environments });
    const t1 = thread("thr_1", 10, {
      projectId: "proj_personal",
      host: { id: "host_a", name: "Local", experimental_icon: "Monitor" },
      environment: {
        id: "env_p1",
        name: null,
        branchName: null,
        providerId: "personal-workspace",
        workspaceDisplayKind: "other",
      } as PluginSidebarThread["environment"],
    });
    const t2 = thread("thr_2", 20, {
      projectId: "proj_personal",
      host: { id: "host_a", name: "Local", experimental_icon: "Monitor" },
      environment: {
        id: "env_p2",
        name: null,
        branchName: null,
        providerId: "personal-workspace",
        workspaceDisplayKind: "other",
      } as PluginSidebarThread["environment"],
    });

    const view = buildInboxView({
      threads: [t1, t2],
      projects: [
        {
          id: "proj_personal",
          name: "Personal",
          isPersonal: true,
          href: "/projects/proj_personal",
          settingsHref: "/projects/proj_personal/settings",
        },
      ],
      parkedThreadIds: new Set(),
      shelfFor: () => "active",
      wakeAtFor: () => null,
      now: 1_000,
      filterPreset: "all",
      searchQuery: "",
      selectedRootIds: new Set(),
      selectionMode: false,
      sidebarMode: "workspaces",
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
      paths,
      workspaceIndex,
      repoFacts: { repoKeyByProject: {} },
      workspaceOwnership: undefined,
      unseenWorkspaces: undefined,
      mergeRepos: false,
      features: [],
      featureAdoptions: {},
    });

    const personalProject = view.treeNodes[0]?.projects[0];
    assert.ok(personalProject);
    assert.equal(personalProject.workspaces.length, 1);
    const workspace = personalProject.workspaces[0];
    assert.ok(workspace);
    assert.equal(workspace.ref.key, personalWorkspaceKey("host_a", "proj_personal"));
    assert.equal(workspace.families.length, 2);

    const tabs = workspaceTabs([t1, t2], workspace.ref.key, "thr_1", workspaceIndex, 1_000);
    assert.deepEqual(
      tabs.map((tab) => tab.thread.id),
      ["thr_2", "thr_1"],
    );
  });
});

/**
 * A pin is a conversation, not a workspace. The workspaces mode draws no
 * conversation rows, so it draws no Pinned section either: the workspace the
 * pin runs in stays under its project, where it can always be found.
 */
describe("pinned workspaces in the whole view", () => {
  const projectOf = (id: string) => ({
    id,
    name: id,
    isPersonal: false,
    href: `/projects/${id}`,
    settingsHref: `/projects/${id}/settings`,
  });
  const pinnedThread = (id: string, environmentId: string) =>
    thread(id, 1, {
      projectId: "proj_a",
      environment: inEnvironment(environmentId),
      isPinned: true,
      pinnedAt: 1,
      pinSortKey: "a",
    });
  const view = (sidebarMode: "threads" | "workspaces") =>
    buildInboxView({
      threads: [
        pinnedThread("pinned", "env_a"),
        thread("other", 2, { projectId: "proj_a", environment: inEnvironment("env_a") }),
      ],
      projects: [projectOf("proj_a")],
      parkedThreadIds: new Set(),
      shelfFor: () => "active",
      wakeAtFor: () => null,
      now: 1_000,
      filterPreset: "all",
      searchQuery: "",
      selectedRootIds: new Set(),
      selectionMode: false,
      sidebarMode,
      groupScope: { kind: "all" },
      organization: {
        assignment: {},
        sections: [],
      },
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
      paths: {
        environments: {
          env_a: { ...environment("env_a", "/code/a"), isWorktree: false, workspaceDisplayKind: null },
        },
        projects: {},
      },
      workspaceIndex: testWorkspaceIndex({
        environments: {
          env_a: { ...environment("env_a", "/code/a"), isWorktree: false, workspaceDisplayKind: null },
        },
      }),
      repoFacts: { repoKeyByProject: {} },
      workspaceOwnership: undefined,
      unseenWorkspaces: undefined,
      mergeRepos: false,
      features: [],
      featureAdoptions: {},
    });

  it("keeps the workspace in its project, pinned conversation and all", () => {
    const result = view("workspaces");
    assert.deepEqual(result.pinnedFamilies, []);
    assert.deepEqual(
      result.treeNodes.flatMap((node) =>
        node.projects.flatMap((project) => project.workspaces.map((workspace) => workspace.families.length)),
      ),
      [2],
      "both conversations stay in the one workspace row",
    );
  });

  it("lifts the pinned conversation into Pinned in the thread mode", () => {
    const result = view("threads");
    assert.deepEqual(
      result.pinnedFamilies.map((entry) => entry.family.root.id),
      ["pinned"],
    );
    assert.deepEqual(
      result.treeNodes.flatMap((node) =>
        node.projects.flatMap((project) => project.workspaces.map((workspace) => workspace.families.length)),
      ),
      [1],
      "the tree keeps the conversation that is not pinned",
    );
  });
});
