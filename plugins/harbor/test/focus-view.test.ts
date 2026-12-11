import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  PluginSidebarProject,
  PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { buildFocusLanes } from "../lib/domain/focus-view.ts";
import type { Feature } from "../lib/domain/features.ts";
import {
  buildInboxView,
  resolveFeaturesSurfaceVisible,
} from "../lib/domain/inbox-view.ts";
import type { WorkspacePaths } from "../lib/domain/workspace.ts";
import { testWorkspaceIndex } from "./_workspace-index.ts";

function thread(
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
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0 },
    indicator: "none",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    isArchived: false,
    archivedAt: null,
    href: `/projects/${projectId}/threads/${id}`,
    isHidden: false,
    environment: null,
    host: null,
    createdAt: 100,
    updatedAt: 100,
    lastReadAt: null,
    latestAttentionAt: 100,
    experimental_statusChangedAt: 100,
    experimental_workEnvironmentIds: [],
    ...overrides,
  };
}

function project(id: string, name = id): PluginSidebarProject {
  return {
    id,
    name,
    isPersonal: false,
    href: `/projects/${id}`,
    settingsHref: `/projects/${id}/settings`,
  };
}

describe("Focus mode, Working strip, and modular sidebar view elements", () => {
  it("groups conversations into Needs you, Working, Unread, and Recent lanes cleanly", () => {
    const lanes = buildFocusLanes({
      now: 10_000,
      projectGroups: [
        {
          project: project("proj_a", "acme-app"),
          families: [
            {
              root: thread("t_idle_new", "proj_a", { updatedAt: 9_000 }),
              children: [],
            },
            {
              root: thread("t_unread", "proj_a", {
                isUnread: true,
                indicator: "unread-success",
                updatedAt: 8_500,
              }),
              children: [],
            },
            {
              root: thread("t_working", "proj_a", {
                indicator: "runtime",
                updatedAt: 8_000,
              }),
              children: [],
            },
            {
              root: thread("t_waiting", "proj_a", {
                hasPendingInteraction: true,
                updatedAt: 5_000,
              }),
              children: [],
            },
            {
              root: thread("t_failed", "proj_a", {
                indicator: "unread-error",
                updatedAt: 4_000,
              }),
              children: [],
            },
          ],
        },
      ],
    });

    assert.deepEqual(
      lanes.map((lane) => lane.id),
      ["needs-you", "working", "unread", "recent"],
    );
    assert.deepEqual(
      lanes.map((lane) => lane.label),
      ["Needs you", "Working", "Unread", "Recent"],
    );
    assert.deepEqual(
      lanes[0]?.entries.map((e) => e.family.root.id),
      ["t_failed", "t_waiting"],
    );
    assert.deepEqual(
      lanes[1]?.entries.map((e) => e.family.root.id),
      ["t_working"],
    );
    assert.deepEqual(
      lanes[2]?.entries.map((e) => e.family.root.id),
      ["t_unread"],
    );
    assert.deepEqual(
      lanes[3]?.entries.map((e) => e.family.root.id),
      ["t_idle_new"],
    );

    const idleOnly = buildFocusLanes({
      now: 10_000,
      projectGroups: [
        {
          project: project("proj_a", "acme-app"),
          families: [{ root: thread("t_idle_new", "proj_a"), children: [] }],
        },
      ],
    });
    assert.deepEqual(
      idleOnly.map((lane) => lane.id),
      ["recent"],
    );
  });

  it("extracts working families once into workingEntries when showWorkingSection is enabled", () => {
    const view = buildInboxView({
      threads: [
        thread("t_pinned_work", "proj_a", {
          isPinned: true,
          indicator: "runtime",
        }),
        thread("t_working", "proj_a", { indicator: "runtime" }),
        thread("t_idle", "proj_a"),
      ],
      projects: [project("proj_a")],
      parkedThreadIds: new Set(),
      shelfFor: () => "active",
      wakeAtFor: () => null,
      now: 1_000,
      filterPreset: "all",
      searchQuery: "",
      selectedRootIds: new Set(),
      selectionMode: false,
      sidebarMode: "threads",
      showWorkingSection: true,
      pinnedScope: "all-groups",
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
      paths: { environments: {}, projects: {} },
      workspaceIndex: testWorkspaceIndex(),
      repoFacts: { repoKeyByProject: {} },
      workspaceOwnership: undefined,
      mergeRepos: false,
      features: [],
      featureAdoptions: {},
    });

    assert.deepEqual(
      view.pinnedFamilies.map((entry) => entry.family.root.id),
      ["t_pinned_work"],
    );
    assert.deepEqual(
      view.workingEntries.map((entry) => entry.family.root.id),
      ["t_working"],
    );
    const treeRootIds = view.treeNodes.flatMap((g) =>
      g.projects.flatMap((p) => p.families.map((f) => f.root.id)),
    );
    assert.deepEqual(treeRootIds, ["t_idle"]);

    const workGroupView = buildInboxView({
      threads: [
        thread("t_pin_work", "proj_a", { isPinned: true }),
        thread("t_pin_personal", "proj_b", { isPinned: true }),
      ],
      projects: [project("proj_a"), project("proj_b")],
      parkedThreadIds: new Set(),
      shelfFor: () => "active",
      wakeAtFor: () => null,
      now: 1_000,
      filterPreset: "all",
      searchQuery: "",
      selectedRootIds: new Set(),
      selectionMode: false,
      sidebarMode: "threads",
      pinnedScope: "active-group",
      groupScope: { kind: "group", groupId: "g_work" },
      organization: {
        assignment: { proj_a: "g_work", proj_b: "g_personal" },
        sections: [
          { id: "g_work", name: "Work", icon: "Folder" },
          { id: "g_personal", name: "Personal", icon: "Home" },
        ],
      },
      organizationIds: new Set(["g_work", "g_personal"]),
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
      paths: { environments: {}, projects: {} },
      workspaceIndex: testWorkspaceIndex(),
      repoFacts: { repoKeyByProject: {} },
      workspaceOwnership: undefined,
      mergeRepos: false,
      features: [],
      featureAdoptions: {},
    });
    assert.deepEqual(
      workGroupView.pinnedFamilies.map((entry) => entry.family.root.id),
      ["t_pin_work"],
    );
  });

  it("keeps active feature threads visible when showFeaturesSurface is disabled", () => {
    const envs = {
      env_feat: {
        id: "env_feat",
        projectId: "proj_a",
        hostId: "host_1",
        path: "/repos/features/f1/acme-app",
        isGitRepo: true,
        isWorktree: true,
        branchName: "feat/f1",
        name: null,
        providerId: null,
        workspaceDisplayKind: "unmanaged-worktree" as const,
      },
    };
    const features: Feature[] = [
      {
        id: "f1",
        name: "Feature One",
        slug: "f1",
        state: "active",
        position: 0,
        rootPath: "/repos/features/f1",
        hostId: "host_1",
      },
    ];
    const paths: WorkspacePaths = {
      environments: envs,
      projects: {
        proj_a: {
          projectId: "proj_a",
          sourcePath: "/repos/acme-app",
          sourceHostId: "host_1",
        },
      },
    };
    const view = buildInboxView({
      threads: [
        thread("t_feat", "proj_a", {
          indicator: "runtime",
          environment: {
            id: "env_feat",
            name: null,
            branchName: "feat/f1",
            path: "/repos/features/f1/acme-app",
            isWorktree: true,
            providerId: null,
            workspaceDisplayKind: "unmanaged-worktree",
          },
        }),
      ],
      projects: [project("proj_a", "acme-app")],
      parkedThreadIds: new Set(),
      shelfFor: () => "active",
      wakeAtFor: () => null,
      now: 1_000,
      filterPreset: "all",
      searchQuery: "",
      selectedRootIds: new Set(),
      selectionMode: false,
      sidebarMode: "focus",
      surface: "features",
      showFeaturesSurface: "off",
      pinnedScope: "off",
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
      workspaceIndex: testWorkspaceIndex({ environments: envs, projects: paths.projects, features }),
      repoFacts: { repoKeyByProject: {} },
      workspaceOwnership: undefined,
      mergeRepos: false,
      features,
      featureAdoptions: {},
    });

    assert.equal(view.firstLevel, "focus");
    assert.equal(view.featureNodes.length, 0);
    assert.deepEqual(
      view.focusLanes.flatMap((lane) => lane.entries.map((e) => e.family.root.id)),
      ["t_feat"],
    );

    assert.equal(
      resolveFeaturesSurfaceVisible({ mode: "auto", features: [] }),
      false,
    );
    assert.equal(
      resolveFeaturesSurfaceVisible({ mode: "auto", features }),
      true,
    );
    assert.equal(
      resolveFeaturesSurfaceVisible({
        mode: "auto",
        features: features.map((feature) => ({ ...feature, state: "archived" as const })),
      }),
      false,
    );
    assert.equal(
      resolveFeaturesSurfaceVisible({ mode: "always", features: [] }),
      true,
    );
    assert.equal(
      resolveFeaturesSurfaceVisible({ mode: "off", features }),
      false,
    );
  });

  it("supports worktreeGrouping always and flat inside Project Tree and search", () => {
    const envs = {
      env_main: {
        id: "env_main",
        projectId: "proj_a",
        hostId: "host_1",
        path: "/repos/acme-app",
        isGitRepo: true,
        isWorktree: false,
        branchName: "main",
        name: null,
        providerId: null,
        workspaceDisplayKind: "other" as const,
      },
      env_wt: {
        id: "env_wt",
        projectId: "proj_a",
        hostId: "host_1",
        path: "/repos/acme-app-wt",
        isGitRepo: true,
        isWorktree: true,
        branchName: "feat/split",
        name: null,
        providerId: null,
        workspaceDisplayKind: "unmanaged-worktree" as const,
      },
    };
    const paths: WorkspacePaths = {
      environments: envs,
      projects: {
        proj_a: {
          projectId: "proj_a",
          sourcePath: "/repos/acme-app",
          sourceHostId: "host_1",
        },
      },
    };
    const common = {
      projects: [project("proj_a", "acme-app")],
      parkedThreadIds: new Set<string>(),
      shelfFor: () => "active" as const,
      wakeAtFor: () => null,
      now: 1_000,
      filterPreset: "all" as const,
      searchQuery: "",
      selectedRootIds: new Set<string>(),
      selectionMode: false,
      sidebarMode: "threads" as const,
      groupScope: { kind: "all" as const },
      organization: { assignment: {}, sections: [] },
      organizationIds: new Set<string>(),
      groups: [],
      viewPreferences: {
        organizationMode: "project" as const,
        projectSort: "manual" as const,
        threadSort: "manual" as const,
        worktreeSort: "manual" as const,
      },
      projectOrder: {},
      familyOrder: {},
      workspaceOrder: {},
      paths,
      repoFacts: { repoKeyByProject: {} },
      workspaceOwnership: undefined,
      mergeRepos: false,
      features: [],
      featureAdoptions: {},
    };

    const singleAlways = buildInboxView({
      ...common,
      threads: [
        thread("t_main", "proj_a", {
          environment: {
            id: "env_main",
            name: null,
            branchName: "main",
            path: "/repos/acme-app",
            isWorktree: false,
            providerId: null,
            workspaceDisplayKind: "other",
          },
        }),
      ],
      workspaceIndex: testWorkspaceIndex({
        environments: { env_main: envs.env_main },
        projects: paths.projects,
      }),
      worktreeGrouping: "always",
    });
    assert.equal(singleAlways.treeNodes[0]?.projects[0]?.showWorkspaces, true);

    const multiFlat = buildInboxView({
      ...common,
      searchQuery: "feat/split",
      threads: [
        thread("t_main", "proj_a", {
          environment: {
            id: "env_main",
            name: null,
            branchName: "main",
            path: "/repos/acme-app",
            isWorktree: false,
            providerId: null,
            workspaceDisplayKind: "other",
          },
        }),
        thread("t_wt", "proj_a", {
          environment: {
            id: "env_wt",
            name: null,
            branchName: "feat/split",
            path: "/repos/acme-app-wt",
            isWorktree: true,
            providerId: null,
            workspaceDisplayKind: "unmanaged-worktree",
          },
        }),
      ],
      workspaceIndex: testWorkspaceIndex({
        environments: envs,
        projects: paths.projects,
      }),
      worktreeGrouping: "flat",
    });
    assert.equal(multiFlat.treeNodes[0]?.projects[0]?.showWorkspaces, false);
    assert.deepEqual(
      multiFlat.treeNodes[0]?.projects[0]?.families.map((f) => f.root.id),
      ["t_wt"],
    );
  });
});
