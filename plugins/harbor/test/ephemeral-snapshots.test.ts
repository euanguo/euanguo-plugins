import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { z } from "zod";

import {
  SIDEBAR_INDEX_MIGRATION,
  createSidebarIndexCache,
  type SidebarIndex,
} from "../lib/agent/index-cache.ts";
import { createAgentToolRegistry } from "../lib/agent/toolkit.ts";
import { registerDestructiveTools } from "../lib/agent/tools-destructive.ts";
import { renderSidebarMap } from "../lib/agent/tools-read.ts";
import type { AgentToolDeps } from "../lib/agent/actions.ts";
import { isEphemeralReviewSnapshotPath } from "../lib/domain/ephemeral-snapshot.ts";
import { inferRepos, type WorkspaceFacts } from "../lib/domain/repo-identity.ts";
import { buildTree, threadAncestors } from "../lib/domain/tree.ts";
import {
  classifyWorktreeTier,
  type WorkspaceEnvironmentDescriptor,
  type WorkspaceProjectDescriptor,
  type WorkspaceRef,
} from "../lib/domain/workspace.ts";
import { buildWorkspaceIndex } from "../lib/domain/workspace-index.ts";
import { physicalWorkspaceKey } from "../lib/domain/workspace-key.ts";
import {
  planWorktreeRemoval,
  removalSubmissionBlocker,
  worktreePlanDigest,
  type WorktreeSurvey,
} from "../lib/domain/worktree-removal.ts";
import { createRepoFactsCache, type WorkspaceProbe } from "../lib/stores/repo-facts.ts";
import { createHarborAgentActions } from "../server/agent-actions.ts";
import { createSidebarIndexService } from "../server/sidebar-index-service.ts";
import { createWorkspaceService } from "../server/workspace-service.ts";
import { createWorktreeRemovalService } from "../server/worktree-removal-service.ts";

const HOST = "host_sample0001";
const PROJECT_ID = "proj_sample0001";
const NOW = 2_000_000_000_000;

function makeEnvironment(
  overrides: Partial<WorkspaceEnvironmentDescriptor> & {
    id: string;
    projectId: string;
    path: string;
  },
): WorkspaceEnvironmentDescriptor {
  return {
    hostId: HOST,
    isGitRepo: false,
    isWorktree: false,
    branchName: null,
    name: null,
    providerId: "project-checkout",
    workspaceDisplayKind: "other",
    managed: false,
    createdAt: NOW - 60_000,
    updatedAt: NOW - 60_000,
    providerInstanceKey: null,
    dangling: false,
    ...overrides,
  };
}

function makeFacts(
  overrides: Partial<WorkspaceFacts> & { path: string; realPath: string | null },
): WorkspaceFacts {
  return {
    hostId: HOST,
    isDirectory: overrides.realPath !== null,
    isMainWorktree: false,
    isLinkedWorktree: false,
    isNestedRepository: false,
    repositoryRoot: null,
    commonDir: null,
    remoteUrl: null,
    worktrees: [],
    ...overrides,
  };
}

function makeRef(overrides: Partial<WorkspaceRef> = {}): WorkspaceRef {
  const path =
    overrides.path ??
    "/repos/.belay-workspaces/acme-app/review-snapshots/rvr_sample0001";
  return {
    kind: "external-directory",
    key: physicalWorkspaceKey(HOST, path),
    label: "rvr_sample0001",
    alias: null,
    branch: null,
    environmentId: "env_sample0001",
    environmentIds: ["env_sample0001"],
    path,
    hostId: HOST,
    diagnostic: null,
    managed: false,
    createdAt: NOW - 60_000,
    dangling: false,
    lastActiveAt: NOW - 30_000,
    ...overrides,
  };
}

function makeSurvey(overrides: Partial<WorktreeSurvey> = {}): WorktreeSurvey {
  return {
    path: "/repos/.belay-workspaces/acme-app/review-snapshots/rvr_sample0001",
    hostId: HOST,
    branch: null,
    bbOwned: false,
    gitWorktree: false,
    directoryExists: true,
    mainRepoPath: "/repos/acme-app",
    changedFiles: 0,
    untrackedFiles: 0,
    aheadCommits: 0,
    baseRef: null,
    threads: 1,
    liveThreads: 0,
    openTerminals: 0,
    ...overrides,
  };
}

function makeThread(
  id: string,
  projectId: string,
  environmentId: string,
  envPath: string,
): PluginSidebarThread {
  return {
    id,
    projectId,
    title: `Thread ${id}`,
    titleFallback: null,
    displayTitle: `Thread ${id}`,
    parentThreadId: null,
    parentNotifications: "auto",
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "codex",
    status: "active",
    runtimeStatus: "active",
    queuedWork: "none",
    hasPendingInteraction: false,
    indicator: "none",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    isArchived: false,
    archivedAt: null,
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0 },
    href: `/projects/${projectId}/threads/${id}`,
    isHidden: false,
    environment: {
      id: environmentId,
      name: null,
      branchName: null,
      path: envPath,
      isWorktree: false,
      providerId: "project-checkout",
      workspaceDisplayKind: "other",
    },
    host: { id: HOST, name: "local", experimental_icon: "Laptop" },
    createdAt: NOW - 10_000,
    updatedAt: NOW - 1_000,
    lastReadAt: NOW,
    latestAttentionAt: 0,
    experimental_statusChangedAt: NOW - 1_000,
    experimental_workEnvironmentIds: [],
  };
}

describe("isEphemeralReviewSnapshotPath", () => {
  it("matches explicit Belay and Workflow Harness review-snapshot namespaces only", () => {
    for (const candidate of [
      "/repos/.belay-workspaces/acme-app/review-snapshots/rvr_sample0001",
      "/repos/.belay-workspaces/acme-app/review-snapshots/rvr_sample-02/",
      "C:\\repos\\.belay-workspaces\\acme-app\\review-snapshots\\rvr_sample0003",
      "/repos/.wh-workspaces/sample-portal/review-snapshots/rev_sample0001",
      "/tmp/bb-workflow-harness/abc123def/review-snapshots/rev_sample0002",
    ]) {
      assert.equal(isEphemeralReviewSnapshotPath(candidate), true, candidate);
    }
  });

  it("rejects traversal, unnamespaced review-snapshots, normal repos, worktrees, and empty values", () => {
    for (const candidate of [
      null,
      undefined,
      "",
      "   ",
      "/",
      "/repos/acme-app",
      "/Users/example/acme-app",
      "/repos/acme-app/worktrees/feat-x",
      "/Users/example/.bb/plugins/environment-git-worktree/host-data/worktrees/thr_sample0001/acme-app",
      "/repos/.belay-workspaces/acme-app/review-snapshots",
      "/repos/.belay-workspaces/acme-app/review-snapshots/rvr_sample0001/subdir",
      "/repos/docs/review-snapshots/rev_final",
      "/var/tmp/review-snapshots/rvr_fallback01",
      "/var/tmp/review-snapshots/rev_fallback02",
      "/Users/example/tmp/../.belay-workspaces/acme-app/review-snapshots/rvr_01",
      "/repos/.wh-workspaces/sample-portal/review-snapshots/../rev_01",
      "/repos/review-snapshots/custom-folder",
      "/repos/my-review-snapshots/rvr_sample0001",
    ]) {
      assert.equal(isEphemeralReviewSnapshotPath(candidate), false, String(candidate));
    }
  });
});

describe("inferRepos ephemeral snapshot isolation and feature orphan exemption", () => {
  it("aggregates 12+ Belay and WH review snapshots into one residue diagnostic with zero fake repos", () => {
    const repoRoot = "/repos/acme-app";
    const snapshotEnvs = [
      ...Array.from({ length: 8 }, (_, idx) =>
        makeEnvironment({
          id: `env_rvr_${idx + 1}`,
          projectId: PROJECT_ID,
          path: `/repos/.belay-workspaces/acme-app/review-snapshots/rvr_sample000${idx + 1}`,
        }),
      ),
      ...Array.from({ length: 3 }, (_, idx) =>
        makeEnvironment({
          id: `env_wh_${idx + 1}`,
          projectId: PROJECT_ID,
          path: `/repos/.wh-workspaces/sample-portal/review-snapshots/rev_sample000${idx + 1}`,
        }),
      ),
      makeEnvironment({
        id: "env_bbwh_1",
        projectId: PROJECT_ID,
        path: "/tmp/bb-workflow-harness/hash01/review-snapshots/rev_sample9999",
      }),
    ];

    const result = inferRepos({
      environments: [
        makeEnvironment({
          id: "env_main",
          projectId: PROJECT_ID,
          path: repoRoot,
          isGitRepo: true,
          providerId: null,
        }),
        ...snapshotEnvs,
      ],
      projects: new Map<string, WorkspaceProjectDescriptor>([
        [PROJECT_ID, { projectId: PROJECT_ID, sourcePath: repoRoot, sourceHostId: HOST }],
      ]),
      facts: [
        makeFacts({
          path: repoRoot,
          realPath: repoRoot,
          isMainWorktree: true,
          repositoryRoot: repoRoot,
          commonDir: `${repoRoot}/.git`,
          remoteUrl: "https://github.com/example/acme-app.git",
        }),
        ...snapshotEnvs.map((env, idx) =>
          makeFacts({
            path: env.path ?? "",
            realPath: idx < 5 ? null : env.path,
            isDirectory: idx >= 5,
          }),
        ),
      ],
    });

    assert.equal(result.repos.length, 1);
    assert.equal(result.repos[0]?.workspaces.length, 1);
    assert.equal(
      result.diagnostics.filter((item) => item.code === "orphan-workspace").length,
      0,
    );
    assert.equal(
      result.diagnostics.filter((item) => item.code === "multi-repo-project").length,
      0,
    );

    const residue = result.diagnostics.filter(
      (item) => item.code === "ephemeral-snapshot-residue",
    );
    assert.equal(residue.length, 1);
    assert.equal(residue[0]?.repoKey, "repo:remote:github.com/example/acme-app");
    assert.deepEqual(residue[0]?.subjects, [
      PROJECT_ID,
      ...snapshotEnvs.map((env) => env.id),
    ]);
    assert.match(residue[0]?.message ?? "", /12 ephemeral review-snapshot environments remain/);
    assert.match(residue[0]?.message ?? "", /5 with missing snapshot directory/);
  });

  it("does not isolate a snapshot path configured as default source, secondary source, or main worktree", () => {
    const snapSource = "/repos/.belay-workspaces/acme-app/review-snapshots/rvr_source01";
    const snapSecondary = "/repos/.belay-workspaces/acme-app/review-snapshots/rvr_secondary01";
    const snapMain = "/repos/.wh-workspaces/sample-portal/review-snapshots/rev_main01";
    const result = inferRepos({
      environments: [
        makeEnvironment({ id: "env_src", projectId: "proj_src", path: snapSource }),
        makeEnvironment({ id: "env_sec", projectId: "proj_src", path: snapSecondary }),
        makeEnvironment({ id: "env_main", projectId: "proj_main", path: snapMain }),
      ],
      projects: new Map([
        ["proj_src", { projectId: "proj_src", sourcePath: snapSource, sourceHostId: HOST }],
        ["proj_main", { projectId: "proj_main", sourcePath: "/repos/acme-app", sourceHostId: HOST }],
      ]),
      additionalProjectSources: [{ hostId: HOST, path: snapSecondary }],
      facts: [
        makeFacts({ path: snapSource, realPath: snapSource }),
        makeFacts({ path: snapSecondary, realPath: snapSecondary }),
        makeFacts({
          path: snapMain,
          realPath: snapMain,
          isMainWorktree: true,
          repositoryRoot: snapMain,
          commonDir: `${snapMain}/.git`,
        }),
      ],
    });

    assert.equal(
      result.diagnostics.filter((item) => item.code === "ephemeral-snapshot-residue").length,
      0,
    );
    assert.equal(result.repos.length, 4);
  });

  it("exempts Harbor feature paths, preserves mixed/shared diagnostics, and truncates >25 subjects", () => {
    const featuresRoot = "/Users/example/.bb/harbor-features";
    const featureDir = `${featuresRoot}/sample-feature`;
    const sharedDir = "/repos/shared-checkout";
    const featureProjectId = "proj_features";
    const inferred = inferRepos({
      environments: [
        makeEnvironment({
          id: "env_feat",
          projectId: featureProjectId,
          path: featureDir,
        }),
      ],
      projects: new Map([
        [featureProjectId, { projectId: featureProjectId, sourcePath: featuresRoot, sourceHostId: HOST }],
      ]),
      facts: [
        makeFacts({ path: featuresRoot, realPath: featuresRoot }),
        makeFacts({
          path: featureDir,
          realPath: featureDir,
          isMainWorktree: true,
          repositoryRoot: featureDir,
          commonDir: `${featureDir}/.git`,
        }),
      ],
      featureOwnedPaths: [{ hostId: HOST, path: featuresRoot }],
    });

    assert.equal(
      inferred.diagnostics.filter((item) => item.code === "orphan-workspace").length,
      0,
    );

    const manySubjects = [
      PROJECT_ID,
      ...Array.from({ length: 30 }, (_, idx) => `env_snap_${idx + 1}`),
    ];

    const index: SidebarIndex = {
      updatedAt: NOW,
      projects: [
        { id: PROJECT_ID, name: "acme-app" },
        { id: featureProjectId, name: "Features" },
      ],
      featureProjectIds: [featureProjectId],
      groups: [],
      assignment: {},
      environments: {
        env_feat: makeEnvironment({
          id: "env_feat",
          projectId: featureProjectId,
          path: featureDir,
        }),
        env_hidden_shared: makeEnvironment({
          id: "env_hidden_shared",
          projectId: featureProjectId,
          path: sharedDir,
        }),
        env_visible_shared: makeEnvironment({
          id: "env_visible_shared",
          projectId: PROJECT_ID,
          path: sharedDir,
        }),
      },
      projectSources: {
        [PROJECT_ID]: { projectId: PROJECT_ID, sourcePath: "/repos/acme-app", sourceHostId: HOST },
        [featureProjectId]: { projectId: featureProjectId, sourcePath: featuresRoot, sourceHostId: HOST },
      },
      repoFacts: {
        repos: [
          {
            key: "repo:dir:hidden",
            kind: "directory",
            name: "sample-feature",
            remoteUrl: null,
            rootPath: null,
            hostIds: [HOST],
            projectIds: [featureProjectId],
            workspaces: [
              {
                key: physicalWorkspaceKey(HOST, featureDir),
                hostId: HOST,
                path: `/private${featureDir}`,
                rawPaths: [featureDir],
                environmentIds: ["env_feat"],
                projectIds: [featureProjectId],
                repoKey: "repo:dir:hidden",
                isMainWorktree: false,
                isLinkedWorktree: false,
                isNestedRepository: false,
                repositoryRoot: null,
              },
              {
                key: physicalWorkspaceKey(HOST, sharedDir),
                hostId: HOST,
                path: sharedDir,
                rawPaths: [sharedDir],
                environmentIds: ["env_hidden_shared", "env_visible_shared"],
                projectIds: [featureProjectId, PROJECT_ID],
                repoKey: "repo:dir:shared",
                isMainWorktree: false,
                isLinkedWorktree: false,
                isNestedRepository: false,
                repositoryRoot: null,
              },
            ],
            unseenWorktrees: [],
            diagnostics: [],
          },
        ],
        diagnostics: [
          {
            code: "orphan-workspace",
            repoKey: "repo:dir:hidden",
            subjects: [featureDir],
            message: "Hidden feature raw path leak",
          },
          {
            code: "orphan-workspace",
            repoKey: "repo:dir:hidden",
            subjects: [`/private${featureDir}`],
            message: "Hidden feature real path leak",
          },
          {
            code: "duplicate-path",
            repoKey: "repo:dir:hidden",
            subjects: ["env_feat"],
            message: "Hidden feature env leak",
          },
          {
            code: "ephemeral-snapshot-residue",
            repoKey: "repo:dir:hidden",
            subjects: [featureProjectId, "env_feat"],
            message: "Hidden feature residue leak",
          },
          {
            code: "split-repo",
            repoKey: "repo:dir:shared",
            subjects: [PROJECT_ID, featureProjectId],
            message: "Mixed split-repo retained",
          },
          {
            code: "ownership-conflict",
            repoKey: "repo:dir:shared",
            subjects: ["env_hidden_shared", PROJECT_ID, featureProjectId],
            message: "Mixed ownership-conflict retained",
          },
          {
            code: "orphan-workspace",
            repoKey: "repo:dir:shared",
            subjects: [sharedDir],
            message: "Shared workspace path retained",
          },
          {
            code: "ephemeral-snapshot-residue",
            repoKey: "repo:remote:github.com/example/acme-app",
            subjects: manySubjects,
            message: "30 ephemeral review-snapshot environments remain",
          },
        ],
        repoKeyByProject: {},
        sourceRepoKeyByProject: {},
        workspaceOwnership: {
          env_feat: {
            environmentId: "env_feat",
            claimedProjectId: featureProjectId,
            ownerProjectId: featureProjectId,
            workspaceKey: physicalWorkspaceKey(HOST, featureDir),
            repoKey: "repo:dir:hidden",
            kind: "external-directory",
            confidence: "claimed",
            conflict: false,
          },
        },
        unseenWorkspaces: {},
        unavailableHostIds: [],
      },
    };

    const rendered = renderSidebarMap(index);
    assert.doesNotMatch(rendered, /Hidden feature raw path leak/);
    assert.doesNotMatch(rendered, /Hidden feature real path leak/);
    assert.doesNotMatch(rendered, /Hidden feature env leak/);
    assert.doesNotMatch(rendered, /Hidden feature residue leak/);
    assert.match(rendered, /Mixed split-repo retained/);
    assert.match(rendered, /Mixed ownership-conflict retained/);
    assert.match(rendered, /Shared workspace path retained/);
    assert.match(rendered, /env_snap_24/);
    assert.doesNotMatch(rendered, /env_snap_25/);
    assert.match(rendered, /\.\.\. \(\+6 more\)/);
  });
});

describe("classifyWorktreeTier and end-to-end active snapshot visibility", () => {
  const base = {
    isActiveWorkspace: false,
    hasOpenPullRequest: false,
    inManualOrder: false,
    lastActiveAt: NOW - 30_000,
    now: NOW,
  };

  it("keeps snapshots primary while open or active and folds immediately once idle", () => {
    const snap = makeRef();
    assert.equal(classifyWorktreeTier({ ...base, ref: snap, openFamilyCount: 1 }), "primary");
    assert.equal(
      classifyWorktreeTier({ ...base, ref: snap, openFamilyCount: 0, isActiveWorkspace: true }),
      "primary",
    );
    assert.equal(classifyWorktreeTier({ ...base, ref: snap, openFamilyCount: 0 }), "inactive");
    assert.equal(
      classifyWorktreeTier({ ...base, ref: snap, openFamilyCount: 0, hasOpenPullRequest: true }),
      "inactive",
    );
    assert.equal(
      classifyWorktreeTier({ ...base, ref: makeRef({ alias: "keep-me" }), openFamilyCount: 0 }),
      "primary",
    );
    assert.equal(
      classifyWorktreeTier({ ...base, ref: snap, openFamilyCount: 0, inManualOrder: true }),
      "primary",
    );
  });

  it("keeps an active blind-review snapshot thread locatable via buildWorkspaceIndex -> buildTree -> threadAncestors", () => {
    const snapPath = "/repos/.belay-workspaces/acme-app/review-snapshots/rvr_live01";
    const mainPath = "/repos/acme-app";
    const environments: Record<string, WorkspaceEnvironmentDescriptor> = {
      env_main: makeEnvironment({
        id: "env_main",
        projectId: PROJECT_ID,
        path: mainPath,
        isGitRepo: true,
        providerId: null,
      }),
      env_snap: makeEnvironment({
        id: "env_snap",
        projectId: PROJECT_ID,
        path: snapPath,
        isGitRepo: false,
      }),
    };
    const projects: Record<string, WorkspaceProjectDescriptor> = {
      [PROJECT_ID]: { projectId: PROJECT_ID, sourcePath: mainPath, sourceHostId: HOST },
    };
    const workspaceIndex = buildWorkspaceIndex({ environments, projects });
    const project = {
      id: PROJECT_ID,
      name: "acme-app",
      isPersonal: false,
      href: `/projects/${PROJECT_ID}`,
      settingsHref: `/projects/${PROJECT_ID}/settings`,
    };

    const activeTree = buildTree({
      projectGroups: [
        {
          project,
          families: [
            { root: makeThread("thr_review01", PROJECT_ID, "env_snap", snapPath), children: [] },
          ],
        },
      ],
      now: NOW,
      assignment: {},
      groupOrder: [],
      workspaceOrder: {},
      ungroupedIcon: "Folder",
      workspaceIndex,
      environments: new Map(Object.entries(environments)),
    });

    const ancestors = threadAncestors(activeTree, "thr_review01");
    assert.ok(ancestors);
    assert.equal(ancestors.projectId, PROJECT_ID);
    assert.equal(ancestors.workspaceKey, physicalWorkspaceKey(HOST, snapPath));
    assert.equal(ancestors.rootId, "thr_review01");

    const idleTree = buildTree({
      projectGroups: [{ project, families: [] }],
      now: NOW,
      assignment: {},
      groupOrder: [],
      workspaceOrder: {},
      ungroupedIcon: "Folder",
      workspaceIndex,
      environments: new Map(Object.entries(environments)),
    });
    assert.deepEqual(
      idleTree[0]?.projects[0]?.inactiveWorkspaces.map((ws) => ws.ref.environmentId),
      ["env_snap"],
    );
  });
});

describe("isDestroyedEnvironment teardown race filtering and secondary source protection", () => {
  it("filters normal teardown while retaining needsRecovery=true, status='failed', and secondary project sources", async () => {
    const db = new Database(":memory:");
    db.exec(SIDEBAR_INDEX_MIGRATION);
    try {
      const secondarySnapSource =
        "/repos/.belay-workspaces/acme-app/review-snapshots/rvr_secondary_src";
      const envList = [
        {
          id: "env_tearing_down",
          projectId: PROJECT_ID,
          hostId: HOST,
          path: "/repos/.belay-workspaces/acme-app/review-snapshots/rvr_td1",
          isGitRepo: false,
          isWorktree: false,
          branchName: null,
          name: null,
          environmentProviderId: "project-checkout",
          workspaceProvisionType: "unmanaged",
          managed: false,
          status: "ready",
          lifecycle: { phase: "teardown", teardown: { needsRecovery: false, status: "running" } },
        },
        {
          id: "env_teardown_null",
          projectId: PROJECT_ID,
          hostId: HOST,
          path: "/repos/.belay-workspaces/acme-app/review-snapshots/rvr_td2",
          isGitRepo: false,
          isWorktree: false,
          branchName: null,
          name: null,
          environmentProviderId: "project-checkout",
          workspaceProvisionType: "unmanaged",
          managed: false,
          status: "ready",
          lifecycle: { phase: "teardown", teardown: null },
        },
        {
          id: "env_teardown_recovery",
          projectId: PROJECT_ID,
          hostId: HOST,
          path: "/repos/stuck-wt",
          isGitRepo: true,
          isWorktree: true,
          branchName: "feat/stuck",
          name: null,
          environmentProviderId: "git-worktree",
          workspaceProvisionType: "managed-worktree",
          managed: true,
          status: "error",
          lifecycle: { phase: "teardown", teardown: { needsRecovery: true } },
        },
        {
          id: "env_teardown_failed",
          projectId: PROJECT_ID,
          hostId: HOST,
          path: "/repos/failed-td-wt",
          isGitRepo: true,
          isWorktree: true,
          branchName: "feat/failed-td",
          name: null,
          environmentProviderId: "git-worktree",
          workspaceProvisionType: "managed-worktree",
          managed: true,
          status: "error",
          lifecycle: { phase: "teardown", teardown: { needsRecovery: false, status: "failed" } },
        },
        {
          id: "env_secondary_source",
          projectId: PROJECT_ID,
          hostId: HOST,
          path: secondarySnapSource,
          isGitRepo: false,
          isWorktree: false,
          branchName: null,
          name: null,
          environmentProviderId: "project-checkout",
          workspaceProvisionType: "unmanaged",
          managed: false,
          status: "ready",
        },
      ];

      const probe: WorkspaceProbe = async (hostId, paths) =>
        paths.map((targetPath) => makeFacts({ hostId, path: targetPath, realPath: targetPath }));
      const service = createSidebarIndexService({
        bb: {
          sdk: {
            environments: { list: async () => envList },
            projects: {
              list: async () => [
                {
                  id: PROJECT_ID,
                  name: "acme-app",
                  sources: [
                    { path: "/repos/acme-app", hostId: HOST, isDefault: true },
                    { path: secondarySnapSource, hostId: HOST, isDefault: false },
                  ],
                },
              ],
            },
          },
          log: { warn() {} },
        } as unknown as BbPluginApi,
        groups: { list: () => [], assignments: () => ({}) } as never,
        repoFacts: createRepoFactsCache({ probe }),
        index: createSidebarIndexCache(db),
      });

      const refreshed = await service.refresh();
      assert.ok(refreshed);
      assert.equal(refreshed.environments.env_tearing_down, undefined);
      assert.equal(refreshed.environments.env_teardown_null, undefined);
      assert.ok(refreshed.environments.env_teardown_recovery);
      assert.ok(refreshed.environments.env_teardown_failed);
      assert.equal(
        refreshed.repoFacts.diagnostics.filter((item) => item.code === "ephemeral-snapshot-residue")
          .length,
        0,
      );
    } finally {
      db.close();
    }
  });
});

describe("worktree_remove adversarial safety checks", () => {
  function mkWorkspaceServiceForTest(options: {
    env: {
      path: string;
      isWorktree?: boolean;
      isGitRepo?: boolean;
      projectId?: string;
    };
    ownSources: readonly { path: string; hostId: string; isDefault?: boolean }[];
    allProjects?: readonly { id: string; sources: readonly { path: string; hostId: string; isDefault?: boolean }[] }[];
    existence?: Record<string, boolean>;
    probeWorkspaceFacts?: WorkspaceProbe;
  }) {
    return createWorkspaceService({
      bb: {
        sdk: {
          environments: {
            get: async () => ({
              id: "env_test",
              projectId: options.env.projectId ?? PROJECT_ID,
              hostId: HOST,
              path: options.env.path,
              branchName: null,
              name: null,
              managed: false,
              isWorktree: options.env.isWorktree ?? false,
              isGitRepo: options.env.isGitRepo ?? false,
              mergeBaseBranch: null,
              baseBranch: null,
              defaultBranch: null,
            }),
          },
          threads: { list: async () => [] },
          terminals: { list: async () => ({ sessions: [] }) },
          projects: {
            get: async () => ({
              id: options.env.projectId ?? PROJECT_ID,
              name: "acme-app",
              sources: options.ownSources,
            }),
            list: async () => options.allProjects ?? [],
          },
          hosts: {
            pathsExist: async () => ({
              existence: options.existence ?? { [options.env.path]: true },
            }),
          },
          plugins: {
            callRpc: async () => ({ outcome: "unavailable" }),
          },
        },
      } as unknown as BbPluginApi,
      removeViaGit: async () => ({ status: "removed" }),
      ...(options.probeWorkspaceFacts === undefined
        ? {}
        : { probeWorkspaceFacts: options.probeWorkspaceFacts }),
    });
  }

  it("blocks macOS /var symlink aliases and cross-project source paths from disk deletion", async () => {
    const varPath = "/var/folders/sample/acme-app";
    const privatePath = "/private/var/folders/sample/acme-app";
    const symlinkService = mkWorkspaceServiceForTest({
      env: { path: varPath },
      ownSources: [{ path: privatePath, hostId: HOST, isDefault: true }],
      probeWorkspaceFacts: async (hostId, paths) =>
        paths.map((p) =>
          makeFacts({
            hostId,
            path: p,
            realPath: p === varPath ? privatePath : p,
          }),
        ),
    });

    const symlinkSurvey = await symlinkService.surveyWorktree("env_test");
    assert.equal(symlinkSurvey.isProjectSource, true);
    assert.equal(
      planWorktreeRemoval(symlinkSurvey).directory.refusal,
      "This is the project's own checkout, not a worktree.",
    );

    const crossProjectService = mkWorkspaceServiceForTest({
      env: { path: "/Users/example/projects/other-parent", projectId: PROJECT_ID },
      ownSources: [{ path: "/repos/acme-app", hostId: HOST, isDefault: true }],
      allProjects: [
        {
          id: "proj_other",
          sources: [{ path: "/Users/example/projects/other-parent/sample-portal", hostId: HOST }],
        },
      ],
      probeWorkspaceFacts: async (hostId, paths) =>
        paths.map((p) => makeFacts({ hostId, path: p, realPath: p })),
    });

    const crossSurvey = await crossProjectService.surveyWorktree("env_test");
    assert.equal(crossSurvey.isProjectSource, true);
    assert.equal(
      removalSubmissionBlocker(planWorktreeRemoval(crossSurvey), {
        deleteDirectory: true,
        acknowledged: true,
      }),
      "unavailable",
    );
    assert.equal(
      removalSubmissionBlocker(planWorktreeRemoval(crossSurvey), {
        deleteDirectory: false,
        acknowledged: false,
      }),
      null,
    );
  });

  it("blocks symlink-escaped snapshots, git-backed snapshots, and unverified probe failures while allowing release-only", async () => {
    const snapPath = "/repos/.belay-workspaces/acme-app/review-snapshots/rvr_escape";

    const escapedService = mkWorkspaceServiceForTest({
      env: { path: snapPath, isGitRepo: false, isWorktree: false },
      ownSources: [{ path: "/repos/acme-app", hostId: HOST, isDefault: true }],
      probeWorkspaceFacts: async (hostId, paths) =>
        paths.map((p) =>
          p === snapPath
            ? makeFacts({ hostId, path: p, realPath: "/Users/example/Documents/notes" })
            : makeFacts({ hostId, path: p, realPath: p }),
        ),
    });
    const escapedSurvey = await escapedService.surveyWorktree("env_test");
    assert.equal(escapedSurvey.snapshotDeleteUnsafe, true);
    assert.match(
      planWorktreeRemoval(escapedSurvey).directory.refusal ?? "",
      /snapshot path could not be verified/,
    );
    assert.notEqual(
      worktreePlanDigest(makeSurvey({ path: snapPath, snapshotDeleteUnsafe: false })),
      worktreePlanDigest(makeSurvey({ path: snapPath, snapshotDeleteUnsafe: true })),
    );

    const gitRepoSnapService = mkWorkspaceServiceForTest({
      env: { path: snapPath, isGitRepo: true, isWorktree: false },
      ownSources: [{ path: "/repos/acme-app", hostId: HOST, isDefault: true }],
      probeWorkspaceFacts: async (hostId, paths) =>
        paths.map((p) =>
          p === snapPath
            ? makeFacts({
                hostId,
                path: p,
                realPath: p,
                commonDir: `${p}/.git`,
                isLinkedWorktree: true,
              })
            : makeFacts({ hostId, path: p, realPath: p }),
        ),
    });
    const gitSnapSurvey = await gitRepoSnapService.surveyWorktree("env_test");
    assert.equal(gitSnapSurvey.snapshotDeleteUnsafe, true);

    const probeFailService = mkWorkspaceServiceForTest({
      env: { path: snapPath, isGitRepo: false, isWorktree: false },
      ownSources: [{ path: "/repos/acme-app", hostId: HOST, isDefault: true }],
      probeWorkspaceFacts: async () => {
        throw new Error("host unreachable");
      },
    });
    const probeFailSurvey = await probeFailService.surveyWorktree("env_test");
    assert.equal(probeFailSurvey.snapshotDeleteUnsafe, true);

    const deletedEnvs: string[] = [];
    const removedDirs: string[] = [];
    const removal = createWorktreeRemovalService({
      bb: {
        sdk: {
          environments: {
            archiveThreads: async () => {},
            delete: async ({ environmentId }: { environmentId: string }) => {
              deletedEnvs.push(environmentId);
            },
          },
        },
      } as unknown as BbPluginApi,
      surveyWorktree: async (id) =>
        id === "env_escape" ? escapedSurvey : probeFailSurvey,
      removeWorktreeDirectory: async ({ path }) => {
        removedDirs.push(path);
        return { directory: "removed", message: null };
      },
      invalidateFacts: () => {},
    });

    const denied = await removal.batchRemove({
      environmentIds: ["env_escape", "env_probe_fail"],
      deleteDirectory: true,
    });
    assert.equal(denied.removedCount, 0);
    assert.equal(denied.skippedCount, 2);
    assert.deepEqual(removedDirs, []);

    const released = await removal.batchRemove({
      environmentIds: ["env_escape", "env_probe_fail"],
      deleteDirectory: false,
    });
    assert.equal(released.removedCount, 2);
    assert.deepEqual(deletedEnvs, ["env_escape", "env_probe_fail"]);
  });

  it("allows valid macOS /private snapshot cleanup and rejects unpreviewed IDs on preview_token confirm", async () => {
    const snapPath = "/var/folders/sample/bb-workflow-harness/hash01/review-snapshots/rev_01";
    const realSnapPath =
      "/private/var/folders/sample/bb-workflow-harness/hash01/review-snapshots/rev_01";
    const service = mkWorkspaceServiceForTest({
      env: { path: snapPath, isGitRepo: false, isWorktree: false },
      ownSources: [{ path: "/repos/acme-app", hostId: HOST, isDefault: true }],
      probeWorkspaceFacts: async (hostId, paths) =>
        paths.map((p) =>
          p === snapPath
            ? makeFacts({ hostId, path: p, realPath: realSnapPath })
            : makeFacts({ hostId, path: p, realPath: p }),
        ),
    });
    const survey = await service.surveyWorktree("env_test");
    assert.equal(survey.isProjectSource, undefined);
    assert.equal(survey.snapshotDeleteUnsafe, undefined);
    assert.equal(planWorktreeRemoval(survey).directory.refusal, null);

    let deleteCalls = 0;
    const removal = createWorktreeRemovalService({
      bb: {
        sdk: {
          environments: {
            archiveThreads: async () => {},
            delete: async () => {
              deleteCalls += 1;
            },
          },
        },
      } as unknown as BbPluginApi,
      surveyWorktree: async () => makeSurvey(),
      removeWorktreeDirectory: async () => ({ directory: "removed", message: null }),
      invalidateFacts: () => {},
    });
    const actions = createHarborAgentActions({
      bb: { realtime: { publish() {} }, sdk: {} } as unknown as BbPluginApi,
      projects: {} as never,
      lifecycle: {} as never,
      bulkDelete: {} as never,
      removal,
      refreshIndex: async () => {},
    });

    const preview = await actions.surveyWorktrees(["env_previewed"]);
    assert.ok(preview.previewToken);
    await assert.rejects(
      () =>
        actions.removeWorktrees({
          environmentIds: ["env_previewed", "env_smuggled"],
          deleteDirectory: true,
          acknowledged: true,
          previewToken: preview.previewToken ?? undefined,
        }),
      /not included in preview_token.*env_smuggled/,
    );
    assert.equal(deleteCalls, 0);
  });

  it("places preview_token at top for 30-item batch and omits force hint on hard directory refusals", async () => {
    const ids = Array.from({ length: 30 }, (_, idx) => `env_snap_${idx + 1}`);
    const envs = Object.fromEntries(
      ids.map((id, idx) => [
        id,
        makeEnvironment({
          id,
          projectId: PROJECT_ID,
          path: `/repos/.belay-workspaces/acme-app/review-snapshots/rvr_batch${idx + 1}`,
        }),
      ]),
    );
    const registrations: {
      name: string;
      parameters: z.ZodTypeAny;
      execute: (params: unknown, context: unknown) => Promise<string>;
    }[] = [];
    const deps: AgentToolDeps = {
      index: () => ({
        updatedAt: NOW,
        projects: [{ id: PROJECT_ID, name: "acme-app" }],
        groups: [],
        assignment: {},
        environments: envs,
        projectSources: {
          [PROJECT_ID]: { projectId: PROJECT_ID, sourcePath: "/repos/acme-app", sourceHostId: HOST },
        },
        repoFacts: {
          repos: [],
          diagnostics: [],
          repoKeyByProject: {},
          sourceRepoKeyByProject: {},
          workspaceOwnership: {},
          unseenWorkspaces: {},
          unavailableHostIds: [],
        },
      }),
      refreshIndex: async () => {},
      actions: {
        surveyWorktrees: async (environmentIds: readonly string[]) => ({
          items: environmentIds.map((environmentId: string) => ({
            environmentId,
            ok: true,
            survey: makeSurvey({ path: envs[environmentId]?.path ?? "" }),
            plan: null,
            digest: `dig_${environmentId}`,
            dirty: false,
            blockedReason: null,
            error: null,
          })),
          previewToken: "wtok_batch30",
        }),
        removeWorktrees: async () => ({
          items: [
            {
              environmentId: "env_snap_1",
              status: "skipped" as const,
              outcome: null,
              reason:
                "This snapshot path could not be verified as a standalone non-git snapshot directory; release the environment without delete_directory instead.",
            },
            {
              environmentId: "env_snap_2",
              status: "skipped" as const,
              outcome: null,
              reason: "git status could not be verified",
            },
          ],
          removedCount: 0,
          skippedCount: 2,
          failedCount: 0,
        }),
      } as unknown as AgentToolDeps["actions"],
    };

    const registry = createAgentToolRegistry({
      bb: {
        agents: {
          registerTool(registration: (typeof registrations)[number]) {
            registrations.push(registration);
          },
        },
      } as never,
      getTier: () => "full",
    });
    registerDestructiveTools(registry, deps);
    const tool = registrations.find((item) => item.name === "harbor_admin_delete");
    assert.ok(tool);

    const preview = await tool.execute(
      tool.parameters.parse({
        action: "worktree_remove",
        environment_ids: ids,
        delete_directory: true,
        acknowledged: false,
      }),
      { threadId: "thr_sample0001", projectId: PROJECT_ID, signal: new AbortController().signal },
    );
    const previewLines = preview.split("\n");
    assert.match(previewLines[0] ?? "", /Inspected 30 worktrees/);
    assert.equal(previewLines[1], "Preview token: wtok_batch30");
    assert.match(previewLines[3] ?? "", /^- env_snap_1: clean \| /);

    const confirm = await tool.execute(
      tool.parameters.parse({
        action: "worktree_remove",
        environment_ids: ["env_snap_1", "env_snap_2"],
        delete_directory: true,
        preview_token: "wtok_batch30",
        acknowledged: true,
      }),
      { threadId: "thr_sample0001", projectId: PROJECT_ID, signal: new AbortController().signal },
    );
    const confirmLines = confirm.split("\n");
    const hardSkip = confirmLines.find((line) => line.includes("env_snap_1")) ?? "";
    const dirtySkip = confirmLines.find((line) => line.includes("env_snap_2")) ?? "";
    assert.doesNotMatch(hardSkip, /pass force: true/);
    assert.match(dirtySkip, /pass force: true/);
  });
});
