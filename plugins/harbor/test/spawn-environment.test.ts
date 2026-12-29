import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

import type { SidebarIndex } from "../lib/agent/index-cache.ts";
import { registerSpawnTool } from "../lib/agent/tools-spawn.ts";
import type { AgentToolRegistry } from "../lib/agent/toolkit.ts";
import { createHarborAgentActions } from "../server/agent-actions.ts";
import { resolveSpawnEnvironment } from "../server/resolve-spawn-environment.ts";
import { workspaceHandlers } from "../server/rpc/workspaces.ts";

interface MockEnvRecord {
  readonly id: string;
  readonly projectId: string;
  readonly hostId: string;
  readonly path: string | null;
  readonly environmentProviderId: string | null;
  readonly workspaceProvisionType?: string | null;
  readonly managed?: boolean;
  readonly status?: string;
  readonly statusMessage?: string | null;
  readonly hostLifecycle?: string;
  readonly lifecycle?: { readonly phase?: string } | null;
  readonly isWorktree?: boolean;
}

function makeMockBb(options: {
  readonly envs?: readonly MockEnvRecord[];
  readonly spawnCalls?: unknown[];
  readonly threadsByEnv?: Readonly<Record<string, readonly { readonly id: string }[]>>;
} = {}): BbPluginApi {
  const envs = options.envs ?? [];
  const spawnCalls = options.spawnCalls ?? [];
  const byId = new Map(envs.map((env) => [env.id, env]));
  return {
    sdk: {
      environments: {
        async get({ environmentId }: { environmentId: string }) {
          const found = byId.get(environmentId);
          if (found === undefined) throw new Error("Not found");
          return found;
        },
        async list({ hostId }: { hostId?: string } = {}) {
          return hostId === undefined
            ? [...envs]
            : envs.filter((env) => env.hostId === hostId);
        },
      },
      threads: {
        async list({ environmentId }: { environmentId?: string } = {}) {
          return environmentId ? (options.threadsByEnv?.[environmentId] ?? []) : [];
        },
        async spawn(args: unknown) {
          spawnCalls.push(args);
          return { id: `thr_spawned_${spawnCalls.length}` };
        },
      },
    },
    log: {
      debug() {},
      info() {},
      warn() {},
      error() {},
    },
  } as unknown as BbPluginApi;
}

function makeIndex(overrides: Partial<SidebarIndex> = {}): SidebarIndex {
  return {
    projects: [
      { id: "proj_personal", name: "Personal" },
      { id: "proj_portal", name: "Sample Portal" },
      { id: "proj_other", name: "Other App" },
    ],
    groups: [],
    assignment: {},
    repoFacts: {
      repos: [],
      diagnostics: [],
      repoKeyByProject: {},
      sourceRepoKeyByProject: {},
      workspaceOwnership: {},
      unseenWorkspaces: {},
      unavailableHostIds: [],
    },
    environments: {},
    projectSources: {},
    truncated: false,
    updatedAt: 1_000,
    ...overrides,
  };
}

describe("resolveSpawnEnvironment", () => {
  it("falls back to host/unmanaged when a re-homed checkout has no record under the owning project yet", async () => {
    const index = makeIndex({
      environments: {
        env_personal: {
          id: "env_personal",
          projectId: "proj_personal",
          hostId: "host_remote",
          path: "/work/sample-portal",
          isGitRepo: true,
          isWorktree: false,
          branchName: "main",
          name: null,
          providerId: "project-checkout",
          workspaceDisplayKind: "other",
          managed: false,
          dangling: false,
        },
      },
      repoFacts: {
        repos: [],
        diagnostics: [],
        repoKeyByProject: {},
        sourceRepoKeyByProject: {},
        workspaceOwnership: {
          env_personal: {
            environmentId: "env_personal",
            claimedProjectId: "proj_personal",
            ownerProjectId: "proj_portal",
            workspaceKey: "ws:host_remote:/work/sample-portal",
            repoKey: "repo:dir:host_remote:/work/sample-portal",
            kind: "project-checkout",
            confidence: "exact-source",
            conflict: true,
          },
        },
        unseenWorkspaces: {},
        unavailableHostIds: [],
      },
    });

    const result = await resolveSpawnEnvironment({
      bb: makeMockBb(),
      projectId: "proj_portal",
      environment: { type: "reuse", environmentId: "env_personal" },
      index,
      ownershipMode: "filesystem",
    });

    assert.equal(result.mayCreateEnvironment, true);
    assert.deepEqual(result.environment, {
      type: "host",
      hostId: "host_remote",
      workspace: { type: "unmanaged", path: "/work/sample-portal" },
    });
  });

  it("swaps to an active same-project environment from the index before creating a new one", async () => {
    const index = makeIndex({
      environments: {
        env_personal: {
          id: "env_personal",
          projectId: "proj_personal",
          hostId: "host_remote",
          path: "/work/sample-portal",
          isGitRepo: true,
          isWorktree: false,
          branchName: "main",
          name: null,
          providerId: "project-checkout",
          workspaceDisplayKind: "other",
          managed: false,
          dangling: false,
        },
        env_portal: {
          id: "env_portal",
          projectId: "proj_portal",
          hostId: "host_remote",
          path: "/work/sample-portal",
          isGitRepo: true,
          isWorktree: false,
          branchName: "main",
          name: null,
          providerId: "project-checkout",
          workspaceDisplayKind: "other",
          managed: false,
          dangling: false,
        },
      },
      repoFacts: {
        repos: [],
        diagnostics: [],
        repoKeyByProject: {},
        sourceRepoKeyByProject: {},
        workspaceOwnership: {
          env_personal: {
            environmentId: "env_personal",
            claimedProjectId: "proj_personal",
            ownerProjectId: "proj_portal",
            workspaceKey: "ws:host_remote:/work/sample-portal",
            repoKey: null,
            kind: "project-checkout",
            confidence: "exact-source",
            conflict: true,
          },
          env_portal: {
            environmentId: "env_portal",
            claimedProjectId: "proj_portal",
            ownerProjectId: "proj_portal",
            workspaceKey: "ws:host_remote:/work/sample-portal",
            repoKey: null,
            kind: "project-checkout",
            confidence: "exact-source",
            conflict: false,
          },
        },
        unseenWorkspaces: {},
        unavailableHostIds: [],
      },
    });

    const result = await resolveSpawnEnvironment({
      bb: makeMockBb(),
      projectId: "proj_portal",
      environment: { type: "reuse", environmentId: "env_personal" },
      index,
      ownershipMode: "filesystem",
    });

    assert.equal(result.mayCreateEnvironment, false);
    assert.deepEqual(result.environment, {
      type: "reuse",
      environmentId: "env_portal",
    });
  });

  it("finds a live same-project replacement across symlink spellings and skips destroyed records", async () => {
    const index = makeIndex({
      environments: {
        env_personal: {
          id: "env_personal",
          projectId: "proj_personal",
          hostId: "host_local",
          path: "/var/work/sample-portal",
          isGitRepo: true,
          isWorktree: false,
          branchName: "main",
          name: null,
          providerId: "project-checkout",
          workspaceDisplayKind: "other",
          managed: false,
          dangling: false,
        },
      },
      repoFacts: {
        repos: [
          {
            key: "repo:dir:host_local:/private/var/work/sample-portal",
            kind: "git-local",
            name: "sample-portal",
            remoteUrl: null,
            rootPath: "/private/var/work/sample-portal",
            hostIds: ["host_local"],
            projectIds: ["proj_personal", "proj_portal"],
            workspaces: [
              {
                key: "ws:host_local:/private/var/work/sample-portal",
                hostId: "host_local",
                path: "/private/var/work/sample-portal",
                rawPaths: ["/var/work/sample-portal"],
                aliases: [],
                environmentIds: ["env_personal"],
                projectIds: ["proj_personal"],
                repoKey: "repo:dir:host_local:/private/var/work/sample-portal",
                isMainWorktree: true,
                isLinkedWorktree: false,
                isNestedRepository: false,
                repositoryRoot: "/private/var/work/sample-portal",
              },
            ],
            unseenWorktrees: [],
            diagnostics: [],
          },
        ],
        diagnostics: [],
        repoKeyByProject: {},
        sourceRepoKeyByProject: {},
        workspaceOwnership: {
          env_personal: {
            environmentId: "env_personal",
            claimedProjectId: "proj_personal",
            ownerProjectId: "proj_portal",
            workspaceKey: "ws:host_local:/private/var/work/sample-portal",
            repoKey: "repo:dir:host_local:/private/var/work/sample-portal",
            kind: "project-checkout",
            confidence: "exact-source",
            conflict: true,
          },
        },
        unseenWorkspaces: {},
        unavailableHostIds: [],
      },
    });

    const bb = makeMockBb({
      envs: [
        {
          id: "env_portal_destroyed",
          projectId: "proj_portal",
          hostId: "host_local",
          path: "/private/var/work/sample-portal",
          environmentProviderId: "project-checkout",
          status: "destroyed",
        },
        {
          id: "env_portal_live",
          projectId: "proj_portal",
          hostId: "host_local",
          path: "/private/var/work/sample-portal/",
          environmentProviderId: "project-checkout",
          status: "ready",
        },
      ],
    });

    const result = await resolveSpawnEnvironment({
      bb,
      projectId: "proj_portal",
      environment: { type: "reuse", environmentId: "env_personal" },
      index,
      ownershipMode: "filesystem",
    });

    assert.equal(result.mayCreateEnvironment, false);
    assert.deepEqual(result.environment, {
      type: "reuse",
      environmentId: "env_portal_live",
    });
  });

  it("refuses cross-project reuse or host/unmanaged inside a foreign BB-managed worktree", async () => {
    const index = makeIndex({
      environments: {
        env_managed_wt: {
          id: "env_managed_wt",
          projectId: "proj_other",
          hostId: "host_local",
          path: "/work/wt/managed-1",
          isGitRepo: true,
          isWorktree: true,
          branchName: "feat/x",
          name: null,
          providerId: "git-worktree",
          workspaceDisplayKind: "managed-worktree",
          managed: true,
          dangling: false,
        },
      },
      repoFacts: {
        repos: [],
        diagnostics: [],
        repoKeyByProject: {},
        sourceRepoKeyByProject: {},
        workspaceOwnership: {
          env_managed_wt: {
            environmentId: "env_managed_wt",
            claimedProjectId: "proj_other",
            ownerProjectId: "proj_portal",
            workspaceKey: "ws:host_local:/work/wt/managed-1",
            repoKey: null,
            kind: "git-worktree",
            confidence: "local-repository",
            conflict: true,
          },
        },
        unseenWorkspaces: {},
        unavailableHostIds: [],
      },
    });

    await assert.rejects(
      () =>
        resolveSpawnEnvironment({
          bb: makeMockBb(),
          projectId: "proj_portal",
          environment: { type: "reuse", environmentId: "env_managed_wt" },
          index,
          ownershipMode: "filesystem",
        }),
      /BB-managed worktree owned by "Other App"/,
    );

    await assert.rejects(
      () =>
        resolveSpawnEnvironment({
          bb: makeMockBb(),
          projectId: "proj_portal",
          environment: {
            type: "host",
            hostId: "host_local",
            workspace: { type: "unmanaged", path: "/work/wt/managed-1" },
          },
          index,
          ownershipMode: "filesystem",
        }),
      /BB-managed worktree owned by "Other App"/,
    );
  });

  it("fails fast on dangling directories removed from disk", async () => {
    const index = makeIndex({
      environments: {
        env_dangling: {
          id: "env_dangling",
          projectId: "proj_portal",
          hostId: "host_local",
          path: "/work/deleted-dir",
          isGitRepo: true,
          isWorktree: true,
          branchName: "old",
          name: null,
          providerId: null,
          workspaceDisplayKind: "unmanaged-worktree",
          managed: false,
          dangling: true,
        },
      },
    });

    await assert.rejects(
      () =>
        resolveSpawnEnvironment({
          bb: makeMockBb(),
          projectId: "proj_portal",
          environment: { type: "reuse", environmentId: "env_dangling" },
          index,
          ownershipMode: "filesystem",
        }),
      /no longer exists on disk/,
    );
  });

  it("recovers destroyed unmanaged environments and rejects destroyed managed worktrees", async () => {
    const bb = makeMockBb({
      envs: [
        {
          id: "env_dead_unmanaged",
          projectId: "proj_portal",
          hostId: "host_local",
          path: "/work/sample-portal",
          environmentProviderId: "project-checkout",
          managed: false,
          status: "destroyed",
        },
        {
          id: "env_dead_managed",
          projectId: "proj_portal",
          hostId: "host_local",
          path: "/work/wt/dead",
          environmentProviderId: "git-worktree",
          workspaceProvisionType: "managed-worktree",
          managed: true,
          hostLifecycle: "removed",
        },
      ],
    });

    const recovered = await resolveSpawnEnvironment({
      bb,
      projectId: "proj_portal",
      environment: { type: "reuse", environmentId: "env_dead_unmanaged" },
      index: makeIndex(),
      ownershipMode: "filesystem",
    });
    assert.equal(recovered.mayCreateEnvironment, true);
    assert.deepEqual(recovered.environment, {
      type: "host",
      hostId: "host_local",
      workspace: { type: "unmanaged", path: "/work/sample-portal" },
    });

    await assert.rejects(
      () =>
        resolveSpawnEnvironment({
          bb,
          projectId: "proj_portal",
          environment: { type: "reuse", environmentId: "env_dead_managed" },
          index: makeIndex(),
          ownershipMode: "filesystem",
        }),
      /managed worktree environment was removed/,
    );
  });

  it("handles cold-start (index=null) cross-project reuse via live environments.get", async () => {
    const bb = makeMockBb({
      envs: [
        {
          id: "env_unindexed",
          projectId: "proj_personal",
          hostId: "host_remote",
          path: "/work/sample-portal",
          environmentProviderId: "project-checkout",
          managed: false,
          status: "ready",
        },
      ],
    });

    const result = await resolveSpawnEnvironment({
      bb,
      projectId: "proj_portal",
      environment: { type: "reuse", environmentId: "env_unindexed" },
      index: null,
      ownershipMode: "filesystem",
    });

    assert.equal(result.mayCreateEnvironment, true);
    assert.deepEqual(result.environment, {
      type: "host",
      hostId: "host_remote",
      workspace: { type: "unmanaged", path: "/work/sample-portal" },
    });
  });

  it("honors claimed ownership mode while enforcing virtual owner in filesystem mode", async () => {
    const index = makeIndex({
      environments: {
        env_personal: {
          id: "env_personal",
          projectId: "proj_personal",
          hostId: "host_local",
          path: "/work/sample-portal",
          isGitRepo: true,
          isWorktree: false,
          branchName: "main",
          name: null,
          providerId: "project-checkout",
          workspaceDisplayKind: "other",
          managed: false,
          dangling: false,
        },
      },
      repoFacts: {
        repos: [],
        diagnostics: [],
        repoKeyByProject: {},
        sourceRepoKeyByProject: {},
        workspaceOwnership: {
          env_personal: {
            environmentId: "env_personal",
            claimedProjectId: "proj_personal",
            ownerProjectId: "proj_portal",
            workspaceKey: "ws:host_local:/work/sample-portal",
            repoKey: null,
            kind: "project-checkout",
            confidence: "exact-source",
            conflict: true,
          },
        },
        unseenWorkspaces: {},
        unavailableHostIds: [],
      },
    });

    await assert.rejects(
      () =>
        resolveSpawnEnvironment({
          bb: makeMockBb(),
          projectId: "proj_personal",
          environment: { type: "reuse", environmentId: "env_personal" },
          index,
          ownershipMode: "filesystem",
        }),
      /belongs to "Sample Portal" \(proj_portal\), not "Personal" \(proj_personal\)/,
    );

    const claimedAllowed = await resolveSpawnEnvironment({
      bb: makeMockBb(),
      projectId: "proj_personal",
      environment: { type: "reuse", environmentId: "env_personal" },
      index,
      ownershipMode: "claimed",
    });
    assert.equal(claimedAllowed.mayCreateEnvironment, false);
    assert.deepEqual(claimedAllowed.environment, {
      type: "reuse",
      environmentId: "env_personal",
    });
  });

  it("rejects cross-project personal-workspace reuse and recovers destroyed personal workspace", async () => {
    const bb = makeMockBb({
      envs: [
        {
          id: "env_pers_dead",
          projectId: "proj_personal",
          hostId: "host_local",
          path: "/tmp/personal-1",
          environmentProviderId: "personal-workspace",
          status: "destroyed",
        },
      ],
    });

    await assert.rejects(
      () =>
        resolveSpawnEnvironment({
          bb,
          projectId: "proj_portal",
          environment: { type: "reuse", environmentId: "env_pers_dead" },
          index: makeIndex(),
          ownershipMode: "claimed",
        }),
      /personal workspace belongs to "Personal"/,
    );

    const recovered = await resolveSpawnEnvironment({
      bb,
      projectId: "proj_personal",
      environment: { type: "reuse", environmentId: "env_pers_dead" },
      index: makeIndex(),
      ownershipMode: "claimed",
    });
    assert.equal(recovered.mayCreateEnvironment, true);
    assert.deepEqual(recovered.environment, {
      type: "host",
      hostId: "host_local",
      workspace: { type: "personal" },
    });
  });

  it("handles errored, removing, cleanup-failed, and teardown environments consistently", async () => {
    const bb = makeMockBb({
      envs: [
        {
          id: "env_err_managed",
          projectId: "proj_portal",
          hostId: "host_local",
          path: "/work/wt/broken",
          environmentProviderId: "git-worktree",
          workspaceProvisionType: "managed-worktree",
          managed: true,
          isWorktree: true,
          status: "error",
          statusMessage: "branch already checked out",
        },
        {
          id: "env_removing_unmanaged",
          projectId: "proj_portal",
          hostId: "host_local",
          path: "/work/sample-portal",
          environmentProviderId: "project-checkout",
          managed: false,
          status: "ready",
          hostLifecycle: "removing",
        },
        {
          id: "env_cleanup_failed",
          projectId: "proj_portal",
          hostId: "host_local",
          path: "/work/sample-portal",
          environmentProviderId: "project-checkout",
          managed: false,
          status: "ready",
          hostLifecycle: "cleanup-failed",
        },
        {
          id: "env_healthy",
          projectId: "proj_portal",
          hostId: "host_local",
          path: "/work/sample-portal",
          environmentProviderId: "project-checkout",
          managed: false,
          status: "ready",
          hostLifecycle: "active",
        },
      ],
    });

    const index = makeIndex({
      environments: {
        env_err_managed: {
          id: "env_err_managed",
          projectId: "proj_portal",
          hostId: "host_local",
          path: "/work/wt/broken",
          isGitRepo: true,
          isWorktree: true,
          branchName: "feat/broken",
          name: null,
          providerId: "git-worktree",
          workspaceDisplayKind: "managed-worktree",
          workspaceProvisionType: "managed-worktree",
          managed: true,
          unusableForSpawn: true,
          dangling: false,
        },
        env_removing_unmanaged: {
          id: "env_removing_unmanaged",
          projectId: "proj_portal",
          hostId: "host_local",
          path: "/work/sample-portal",
          isGitRepo: true,
          isWorktree: false,
          branchName: "main",
          name: null,
          providerId: "project-checkout",
          workspaceDisplayKind: "other",
          managed: false,
          unusableForSpawn: true,
          dangling: false,
        },
      },
    });

    await assert.rejects(
      () =>
        resolveSpawnEnvironment({
          bb,
          projectId: "proj_portal",
          environment: { type: "reuse", environmentId: "env_err_managed" },
          index,
          ownershipMode: "filesystem",
        }),
      /error state \(branch already checked out\)/,
    );

    // Must skip env_cleanup_failed and pick env_healthy instead.
    const healed = await resolveSpawnEnvironment({
      bb,
      projectId: "proj_portal",
      environment: { type: "reuse", environmentId: "env_removing_unmanaged" },
      index,
      ownershipMode: "filesystem",
    });
    assert.equal(healed.mayCreateEnvironment, false);
    assert.deepEqual(healed.environment, {
      type: "reuse",
      environmentId: "env_healthy",
    });
  });

  it("recognizes workspaceProvisionType=personal even without providerId and differentiates harbor-multi-repo from foreign managed providers", async () => {
    const bb = makeMockBb({
      envs: [
        {
          id: "env_personal_provision",
          projectId: "proj_personal",
          hostId: "host_local",
          path: "/tmp/p-2",
          environmentProviderId: null,
          workspaceProvisionType: "personal",
          status: "ready",
        },
        {
          id: "env_cloud_managed",
          projectId: "proj_other",
          hostId: "host_remote",
          path: "/workspace/app",
          environmentProviderId: "cloud-sandbox",
          workspaceProvisionType: null,
          managed: true,
          isWorktree: false,
          status: "ready",
        },
        {
          id: "env_harbor_feature",
          projectId: "proj_other",
          hostId: "host_local",
          path: "/work/harbor-features/feat-1",
          environmentProviderId: "harbor-multi-repo",
          workspaceProvisionType: null,
          managed: true,
          isWorktree: false,
          status: "ready",
        },
      ],
    });

    await assert.rejects(
      () =>
        resolveSpawnEnvironment({
          bb,
          projectId: "proj_portal",
          environment: { type: "reuse", environmentId: "env_personal_provision" },
          index: makeIndex(),
          ownershipMode: "claimed",
        }),
      /personal workspace belongs to "Personal"/,
    );

    await assert.rejects(
      () =>
        resolveSpawnEnvironment({
          bb,
          projectId: "proj_portal",
          environment: { type: "reuse", environmentId: "env_cloud_managed" },
          index: makeIndex(),
          ownershipMode: "claimed",
        }),
      /managed environment owned by "Other App"/,
    );

    const featureConverted = await resolveSpawnEnvironment({
      bb,
      projectId: "proj_portal",
      environment: { type: "reuse", environmentId: "env_harbor_feature" },
      index: makeIndex(),
      ownershipMode: "claimed",
    });
    assert.equal(featureConverted.mayCreateEnvironment, true);
    assert.deepEqual(featureConverted.environment, {
      type: "host",
      hostId: "host_local",
      workspace: { type: "unmanaged", path: "/work/harbor-features/feat-1" },
    });
  });

  it("allows spawn when a cached dangling directory is verified to exist again on disk", async () => {
    const index = makeIndex({
      environments: {
        env_recreated: {
          id: "env_recreated",
          projectId: "proj_portal",
          hostId: "host_local",
          path: "/work/recreated-dir",
          isGitRepo: true,
          isWorktree: false,
          branchName: "main",
          name: null,
          providerId: "project-checkout",
          workspaceDisplayKind: "other",
          managed: false,
          dangling: true,
        },
      },
    });

    const result = await resolveSpawnEnvironment({
      bb: makeMockBb(),
      projectId: "proj_portal",
      environment: { type: "reuse", environmentId: "env_recreated" },
      index,
      ownershipMode: "filesystem",
      verifyPathExists: async () => true,
    });
    assert.equal(result.mayCreateEnvironment, false);
    assert.deepEqual(result.environment, {
      type: "reuse",
      environmentId: "env_recreated",
    });
  });
});

describe("workspaceHandlers spawnThread and activateOrphan integration", () => {
  it("spawnThread rewrites cross-project reuse to host/unmanaged and refreshes the index", async () => {
    const spawnCalls: unknown[] = [];
    const refreshCalls: unknown[] = [];
    const index = makeIndex({
      environments: {
        env_personal: {
          id: "env_personal",
          projectId: "proj_personal",
          hostId: "host_remote",
          path: "/work/sample-portal",
          isGitRepo: true,
          isWorktree: false,
          branchName: "main",
          name: null,
          providerId: "project-checkout",
          workspaceDisplayKind: "other",
          managed: false,
          dangling: false,
        },
      },
      repoFacts: {
        repos: [],
        diagnostics: [],
        repoKeyByProject: {},
        sourceRepoKeyByProject: {},
        workspaceOwnership: {
          env_personal: {
            environmentId: "env_personal",
            claimedProjectId: "proj_personal",
            ownerProjectId: "proj_portal",
            workspaceKey: "ws:host_remote:/work/sample-portal",
            repoKey: null,
            kind: "project-checkout",
            confidence: "exact-source",
            conflict: true,
          },
        },
        unseenWorkspaces: {},
        unavailableHostIds: [],
      },
    });

    const handlers = workspaceHandlers({
      bb: makeMockBb({ spawnCalls }),
      projects: {} as never,
      harborAgentActions: {} as never,
      readWorkspaceDescriptors: async () => ({
        environments: {},
        projects: {},
        truncated: false,
      }),
      refreshSidebarIndex: async (options) => {
        refreshCalls.push(options ?? {});
        return index;
      },
      getWorkspaceOwnershipMode: async () => "filesystem",
      removal: {} as never,
    });

    const res = await handlers.spawnThread({
      request: {
        projectId: "proj_portal",
        providerId: "codex",
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "accept-edits",
        environment: { type: "reuse", environmentId: "env_personal" },
        input: [{ type: "text", text: "Hello", mentions: [] }],
      },
    });

    assert.equal(res.threadId, "thr_spawned_1");
    assert.equal(spawnCalls.length, 1);
    const sent = spawnCalls[0] as { projectId: string; environment: unknown };
    assert.equal(sent.projectId, "proj_portal");
    assert.deepEqual(sent.environment, {
      type: "host",
      hostId: "host_remote",
      workspace: { type: "unmanaged", path: "/work/sample-portal" },
    });
    assert.ok(
      refreshCalls.some(
        (call) => (call as { afterWrite?: boolean }).afterWrite === true,
      ),
    );
  });

  it("activateOrphan ignores wrong-project and destroyed environments at the target path", async () => {
    const spawnCalls: unknown[] = [];
    const bb = makeMockBb({
      envs: [
        {
          id: "env_wrong_project",
          projectId: "proj_personal",
          hostId: "host_remote",
          path: "/work/sample-wt",
          environmentProviderId: null,
          status: "ready",
        },
        {
          id: "env_destroyed_same_project",
          projectId: "proj_portal",
          hostId: "host_remote",
          path: "/work/sample-wt",
          environmentProviderId: null,
          status: "destroyed",
        },
      ],
      spawnCalls,
    });

    const handlers = workspaceHandlers({
      bb,
      projects: {} as never,
      harborAgentActions: {} as never,
      readWorkspaceDescriptors: async () => ({
        environments: {},
        projects: {},
        truncated: false,
      }),
      refreshSidebarIndex: async () => makeIndex(),
      removal: {} as never,
    });

    const outcome = await handlers.worktreeAction({
      action: "activateOrphan",
      hostId: "host_remote",
      projectId: "proj_portal",
      path: "/work/sample-wt/",
    });

    assert.deepEqual(outcome, { environmentId: null, threadId: "thr_spawned_1" });
    const sent = spawnCalls[0] as { projectId: string; environment: unknown };
    assert.equal(sent.projectId, "proj_portal");
    assert.deepEqual(sent.environment, {
      type: "host",
      hostId: "host_remote",
      workspace: { type: "unmanaged", path: "/work/sample-wt" },
    });
  });

  it("harborAgentActions.spawnThread heals cross-project reuse instead of sending 409", async () => {
    const spawnCalls: unknown[] = [];
    const bb = makeMockBb({
      envs: [
        {
          id: "env_personal",
          projectId: "proj_personal",
          hostId: "host_local",
          path: "/work/sample-portal",
          environmentProviderId: "project-checkout",
          managed: false,
          status: "ready",
        },
      ],
      spawnCalls,
    });
    let refreshed = false;
    const actions = createHarborAgentActions({
      bb,
      projects: {} as never,
      lifecycle: {} as never,
      bulkDelete: {} as never,
      removal: {} as never,
      getSidebarIndex: () => null,
      refreshIndex: async () => {
        refreshed = true;
      },
    });

    const threadId = await actions.spawnThread({
      projectId: "proj_portal",
      prompt: "Check repo",
      environment: { type: "reuse", environmentId: "env_personal" },
    });

    assert.equal(threadId, "thr_spawned_1");
    assert.equal(refreshed, true);
    assert.deepEqual(
      (spawnCalls[0] as { environment: unknown }).environment,
      {
        type: "host",
        hostId: "host_local",
        workspace: { type: "unmanaged", path: "/work/sample-portal" },
      },
    );
  });

  it("harbor_thread_spawn isolates per-item spawn errors in batch spawns", async () => {
    const tools = new Map<string, (params: unknown, ctx: { threadId: string }) => Promise<string>>();
    const registry: AgentToolRegistry = {
      tools: [],
      tier: () => "full",
      enabledToolNames: () => [],
      isEnabled: () => true,
      register(def) {
        tools.set(def.name, def.execute as (params: unknown, ctx: { threadId: string }) => Promise<string>);
      },
    };
    registerSpawnTool(registry, {
      locate: () => null,
      threadLocation: async () => ({ path: null, environmentId: null }),
      environment: async (id) =>
        id === "env_ok" || id === "env_fail"
          ? { path: `/work/${id}`, projectId: "proj_portal", hostId: "host_local" }
          : null,
      homeProject: async () => null,
      resolveProject: async () => ({ id: "proj_portal", name: "Sample Portal" }),
      spawn: async (args) => {
        if (
          args.environment?.type === "reuse" &&
          args.environment.environmentId === "env_fail"
        ) {
          throw new Error("Simulated managed worktree conflict");
        }
        return "thr_ok_1";
      },
    });

    const exec = tools.get("harbor_thread_spawn");
    assert.ok(exec);
    const out = await exec(
      {
        spawns: [
          { prompt: "Good task", environment_id: "env_ok" },
          { prompt: "Failing task", environment_id: "env_fail" },
        ],
      },
      { threadId: "thr_caller" },
    );

    assert.match(out, /Spawned 1\/2 threads:/);
    assert.match(out, /Started thr_ok_1/);
    assert.match(out, /Simulated managed worktree conflict/);
  });
});
