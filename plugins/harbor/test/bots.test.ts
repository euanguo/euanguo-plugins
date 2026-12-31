import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  PluginSidebarProject,
  PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";

import { BOT_PROVIDER_ID, isBotThread } from "../lib/domain/bots.ts";
import { buildInboxView, type InboxViewInput } from "../lib/domain/inbox-view.ts";
import type { ManualOrderMap } from "../lib/domain/manual-order.ts";
import {
  botsScopeFromLayout,
  DEFAULT_SIDEBAR_SECTION_LAYOUT,
  isSidebarSectionVisible,
  resolveSidebarSectionLayout,
  setSidebarSectionVisible,
} from "../lib/domain/sidebar-section-layout.ts";
import {
  BOTS_VIRTUAL_WORKSPACE_KEY,
  noWorkspaceVirtualKey,
  virtualWorkspaceKeyOfThread,
  workspaceTabs,
} from "../lib/domain/workspace-tabs.ts";
import { workspaceTypeIcon } from "../lib/domain/workspace-view.ts";
import { testWorkspaceIndex } from "./_workspace-index.ts";

const NOW = 1_750_000_000_000;
const EMPTY_ORDER: ManualOrderMap = {};

function makeThread(
  id: string,
  projectId: string,
  overrides: Partial<PluginSidebarThread> = {},
): PluginSidebarThread {
  return {
    id,
    projectId,
    title: id,
    titleFallback: null,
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
    pinSortKey: null,
    pinnedAt: null,
    isArchived: false,
    isHidden: false,
    archivedAt: null,
    createdAt: NOW - 10_000,
    updatedAt: NOW - 5_000,
    lastReadAt: NOW - 5_000,
    latestAttentionAt: NOW - 5_000,
    experimental_statusChangedAt: NOW - 5_000,
    host: null,
    environment: null,
    experimental_workEnvironmentIds: [],
    href: `/threads/${id}`,
    ...overrides,
  };
}

const PROJECTS: PluginSidebarProject[] = [
  {
    id: "proj_sample0001",
    name: "acme-app",
    href: "/projects/proj_sample0001",
    settingsHref: "/projects/proj_sample0001/settings",
    isPersonal: false,
  },
  {
    id: "proj_personal",
    name: "Personal",
    href: "/projects/proj_personal",
    settingsHref: "/projects/proj_personal/settings",
    isPersonal: true,
  },
];

const CHECKOUT_ENV = {
  id: "env_checkout",
  name: null,
  branchName: "main",
  path: "/work/acme-app",
  isWorktree: false,
  providerId: "project-checkout",
  workspaceDisplayKind: "other" as const,
};

const PATHS = {
  projects: {
    proj_sample0001: {
      projectId: "proj_sample0001",
      sourcePath: "/work/acme-app",
      sourceHostId: "host_local",
    },
  },
  environments: {
    env_checkout: {
      id: "env_checkout",
      projectId: "proj_sample0001",
      path: "/work/acme-app",
      hostId: "host_local",
      providerId: "project-checkout",
      isGitRepo: true,
      isWorktree: false,
      branchName: "main",
      name: null,
      workspaceDisplayKind: "other" as const,
      managed: false,
    },
  },
  hosts: {
    host_local: { id: "host_local", name: "Local" },
  },
  localHostId: "host_local",
};

function baseInput(
  threads: readonly PluginSidebarThread[],
  overrides: Partial<InboxViewInput> = {},
): InboxViewInput {
  return {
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
    organization: {
      sections: [
        { id: "grp_work", name: "Work", icon: "Folder" },
        { id: "grp_personal", name: "Personal", icon: "Home" },
      ],
      assignment: {
        proj_sample0001: "grp_work",
        proj_personal: "grp_personal",
      },
    },
    organizationIds: new Set(["grp_work", "grp_personal"]),
    groups: [
      { id: "grp_work", name: "Work", icon: "Folder", position: 0 },
      { id: "grp_personal", name: "Personal", icon: "Home", position: 1 },
    ],
    viewPreferences: {
      organizationMode: "project",
      projectSort: "manual",
      threadSort: "manual",
      worktreeSort: "manual",
    },
    projectOrder: EMPTY_ORDER,
    familyOrder: EMPTY_ORDER,
    workspaceOrder: EMPTY_ORDER,
    paths: PATHS,
    repoFacts: { repoKeyByProject: {} },
    workspaceOwnership: undefined,
    workspaceIndex: testWorkspaceIndex({
      environments: PATHS.environments,
      projects: PATHS.projects,
    }),
    sidebarMode: "threads",
    mergeRepos: false,
    features: [],
    featureAdoptions: {},
    worktreeGrouping: "multi-only",
    ...overrides,
  };
}

describe("bots section layout & extraction", () => {
  it("defaults bots section to top[0] as all-groups and inserts at top[0] for legacy stored layouts", () => {
    assert.equal(isSidebarSectionVisible(DEFAULT_SIDEBAR_SECTION_LAYOUT, "bots"), true);
    assert.equal(botsScopeFromLayout(DEFAULT_SIDEBAR_SECTION_LAYOUT), "all-groups");
    assert.equal(DEFAULT_SIDEBAR_SECTION_LAYOUT.top[0]?.id, "bots");

    const legacyStored = resolveSidebarSectionLayout({
      top: ["featuresSwitch:auto", "groupTabs:always"],
      before: [],
      after: ["snoozed", "settled"],
      bottom: [],
      hidden: ["pinned:all-groups", "working", "modeSwitcher:full"],
    });
    assert.equal(botsScopeFromLayout(legacyStored), "all-groups");
    assert.equal(legacyStored.top[0]?.id, "bots");
    assert.deepEqual(
      legacyStored.top.map((token) => token.id),
      ["bots", "featuresSwitch", "groupTabs"],
    );

    const hidden = setSidebarSectionVisible(DEFAULT_SIDEBAR_SECTION_LAYOUT, "bots", false);
    assert.equal(botsScopeFromLayout(hidden), "off");
  });

  it("extracts bb--bots threads out of project trees in Threads and Workspaces modes without splitting single-checkout repos", () => {
    const codeThread = makeThread("thr_code_1", "proj_sample0001", {
      environment: CHECKOUT_ENV,
      updatedAt: NOW - 3_000,
    });
    const botWork = makeThread("thr_bot_1", "proj_sample0001", {
      providerId: BOT_PROVIDER_ID,
      environment: null,
      status: "active",
      runtimeStatus: "active",
      indicator: "runtime",
      updatedAt: NOW - 2_000,
    });
    const botPersonal = makeThread("thr_bot_2", "proj_personal", {
      providerId: BOT_PROVIDER_ID,
      environment: null,
      updatedAt: NOW - 1_000,
    });

    assert.equal(isBotThread(botWork), true);
    assert.equal(isBotThread(codeThread), false);

    // Threads mode with all-groups: both bots extracted, acme-app stays single-workspace flat
    const treeView = buildInboxView(
      baseInput([codeThread, botWork, botPersonal], {
        sidebarMode: "threads",
        botsScope: "all-groups",
        groupScope: { kind: "group", groupId: "grp_work" },
      }),
    );
    assert.deepEqual(
      treeView.botEntries.map((entry) => entry.family.root.id),
      ["thr_bot_1", "thr_bot_2"],
    );
    const acmeProject = treeView.treeNodes
      .flatMap((group) => group.projects)
      .find((project) => project.project.id === "proj_sample0001");
    assert.ok(acmeProject);
    assert.equal(acmeProject.showWorkspaces, false);
    assert.deepEqual(
      acmeProject.families.map((family) => family.root.id),
      ["thr_code_1"],
    );

    // active-group narrows bots to the selected group tab
    const activeGroupView = buildInboxView(
      baseInput([codeThread, botWork, botPersonal], {
        sidebarMode: "threads",
        botsScope: "active-group",
        groupScope: { kind: "group", groupId: "grp_work" },
      }),
    );
    assert.deepEqual(
      activeGroupView.botEntries.map((entry) => entry.family.root.id),
      ["thr_bot_1"],
    );
  });

  it("keeps pinned Bots in Pinned (not duplicated) in Threads mode, and surfaces them in Bots in Workspaces mode", () => {
    const pinnedBot = makeThread("thr_bot_pin", "proj_sample0001", {
      providerId: BOT_PROVIDER_ID,
      isPinned: true,
      pinnedAt: NOW - 1_000,
    });
    const plainBot = makeThread("thr_bot_plain", "proj_sample0001", {
      providerId: BOT_PROVIDER_ID,
    });

    const threadsView = buildInboxView(
      baseInput([pinnedBot, plainBot], {
        sidebarMode: "threads",
        pinnedScope: "all-groups",
        botsScope: "all-groups",
      }),
    );
    assert.deepEqual(
      threadsView.pinnedFamilies.map((entry) => entry.family.root.id),
      ["thr_bot_pin"],
    );
    assert.deepEqual(
      threadsView.botEntries.map((entry) => entry.family.root.id),
      ["thr_bot_plain"],
    );

    const workspacesView = buildInboxView(
      baseInput([pinnedBot, plainBot], {
        sidebarMode: "workspaces",
        pinnedScope: "all-groups",
        botsScope: "all-groups",
      }),
    );
    assert.equal(workspacesView.pinnedFamilies.length, 0);
    assert.deepEqual(
      workspacesView.botEntries.map((entry) => entry.family.root.id),
      ["thr_bot_pin", "thr_bot_plain"],
    );

    // Focus mode keeps bots in attention lanes instead of extracting a separate Bots section
    const focusView = buildInboxView(
      baseInput([plainBot], {
        sidebarMode: "focus",
        botsScope: "all-groups",
      }),
    );
    assert.equal(focusView.botEntries.length, 0);
    assert.equal(
      focusView.focusLanes.some((lane) =>
        lane.entries.some((entry) => entry.family.root.id === "thr_bot_plain"),
      ),
      true,
    );
  });

  it("labels fallback environmentless buckets cleanly as Bots or No workspace when Bots section is off", () => {
    const codeThread = makeThread("thr_code_1", "proj_sample0001", {
      environment: CHECKOUT_ENV,
    });
    const botThread = makeThread("thr_bot_1", "proj_sample0001", {
      providerId: BOT_PROVIDER_ID,
      environment: null,
    });
    const nonBotNoEnv = makeThread("thr_noenv_1", "proj_sample0001", {
      providerId: "codex",
      environment: null,
    });

    const botsOffView = buildInboxView(
      baseInput([codeThread, botThread], {
        sidebarMode: "threads",
        botsScope: "off",
      }),
    );
    const acmeWithBot = botsOffView.treeNodes
      .flatMap((group) => group.projects)
      .find((project) => project.project.id === "proj_sample0001");
    assert.ok(acmeWithBot);
    const botBucket = acmeWithBot.workspaces.find((ws) => ws.ref.key === "__no_workspace__");
    assert.ok(botBucket);
    assert.equal(botBucket.ref.label, "Bots");
    assert.equal(
      workspaceTypeIcon({
        kind: botBucket.ref.kind,
        featureId: null,
        parentKey: null,
        label: botBucket.ref.label,
      }),
      "Bot",
    );

    const mixedView = buildInboxView(
      baseInput([codeThread, nonBotNoEnv], {
        sidebarMode: "threads",
        botsScope: "off",
      }),
    );
    const acmeMixed = mixedView.treeNodes
      .flatMap((group) => group.projects)
      .find((project) => project.project.id === "proj_sample0001");
    assert.ok(acmeMixed);
    const noWsBucket = acmeMixed.workspaces.find((ws) => ws.ref.key === "__no_workspace__");
    assert.ok(noWsBucket);
    assert.equal(noWsBucket.ref.label, "No workspace");
  });
});

describe("virtual workspace keys for header tabs", () => {
  it("groups environmentless Bots together under BOTS_VIRTUAL_WORKSPACE_KEY and isolates non-bot environmentless threads per project", () => {
    const botA = makeThread("thr_bot_a", "proj_sample0001", {
      providerId: BOT_PROVIDER_ID,
      environment: null,
      createdAt: NOW - 2_000,
    });
    const botB = makeThread("thr_bot_b", "proj_personal", {
      providerId: BOT_PROVIDER_ID,
      environment: null,
      createdAt: NOW - 1_000,
    });
    const codeThread = makeThread("thr_code_1", "proj_sample0001", {
      environment: CHECKOUT_ENV,
      createdAt: NOW - 500,
    });
    const noEnvOther = makeThread("thr_noenv_1", "proj_sample0001", {
      providerId: "codex",
      environment: null,
      createdAt: NOW - 400,
    });

    assert.equal(virtualWorkspaceKeyOfThread(botA), BOTS_VIRTUAL_WORKSPACE_KEY);
    assert.equal(
      virtualWorkspaceKeyOfThread(noEnvOther),
      noWorkspaceVirtualKey("proj_sample0001"),
    );

    const index = testWorkspaceIndex({
      environments: PATHS.environments,
      projects: PATHS.projects,
    });
    const botTabs = workspaceTabs(
      [botA, botB, codeThread, noEnvOther],
      BOTS_VIRTUAL_WORKSPACE_KEY,
      botA.id,
      index,
      NOW,
    );
    assert.deepEqual(
      botTabs.map((tab) => tab.thread.id),
      ["thr_bot_b", "thr_bot_a"],
    );

    const noEnvTabs = workspaceTabs(
      [botA, botB, codeThread, noEnvOther],
      noWorkspaceVirtualKey("proj_sample0001"),
      noEnvOther.id,
      index,
      NOW,
    );
    assert.deepEqual(
      noEnvTabs.map((tab) => tab.thread.id),
      ["thr_noenv_1"],
    );
  });
});
