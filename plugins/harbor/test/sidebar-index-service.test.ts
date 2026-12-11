import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

import {
  SIDEBAR_INDEX_MIGRATION,
  createSidebarIndexCache,
} from "../lib/agent/index-cache.ts";
import { createSidebarIndexService } from "../server/sidebar-index-service.ts";

const WORKSPACE_PATH_LIMIT = 500;

function serviceFor(count: number) {
  const environments = Array.from({ length: count }, (_, index) => ({
    id: `env_${index}`,
    projectId: "proj_main",
    hostId: "host_1",
    path: `/work/trees/${index}`,
    isGitRepo: true,
    isWorktree: true,
    branchName: null,
    name: null,
    environmentProviderId: "worktree",
    workspaceProvisionType: "unmanaged-worktree",
  }));
  const bb = {
    sdk: {
      environments: {
        async list({ limit }: { limit?: number }) {
          return environments.slice(0, limit);
        },
      },
      projects: {
        async list() {
          return [
            {
              id: "proj_main",
              name: "Main",
              sources: [{ path: "/work/repo", hostId: "host_1" }],
            },
          ];
        },
      },
    },
    log: {
      warn() {},
    },
  } as unknown as BbPluginApi;
  const db = new Database(":memory:");
  db.exec(SIDEBAR_INDEX_MIGRATION);
  const index = createSidebarIndexCache(db);
  const service = createSidebarIndexService({
    bb,
    groups: {
      list() {
        return [];
      },
      assignments() {
        return {};
      },
    } as never,
    repoFacts: {
      async read() {
        return {
          facts: [
            {
              hostId: "host_1",
              path: "/work/repo",
              realPath: "/work/repo",
              isDirectory: true,
              isMainWorktree: true,
              isLinkedWorktree: false,
              isNestedRepository: false,
              repositoryRoot: "/work/repo",
              commonDir: "/work/repo/.git",
              remoteUrl: null,
              worktrees: [],
            },
          ],
          unavailableHostIds: [],
        };
      },
    } as never,
    index,
  });
  return { service, db };
}

describe("sidebar index truncation", () => {
  it("marks an environment read that exceeds the path cap", async () => {
    const { service, db } = serviceFor(WORKSPACE_PATH_LIMIT + 1);
    try {
      const next = await service.refresh();
      assert.equal(next?.truncated, true);
      assert.equal(Object.keys(next?.environments ?? {}).length, 500);
      assert.ok(next?.environments.env_0);
      assert.equal(next?.environments.env_0?.path, "/work/trees/0");
    } finally {
      db.close();
    }
  });

  it("does not call an exact cap truncated", async () => {
    const { service, db } = serviceFor(WORKSPACE_PATH_LIMIT);
    try {
      const next = await service.refresh();
      assert.equal(next?.truncated, false);
      assert.equal(Object.keys(next?.environments ?? {}).length, 500);
    } finally {
      db.close();
    }
  });
});

describe("sidebar index host discovery", () => {
  it("populates host descriptors and resolves localHostId when hosts API is present", async () => {
    const { db } = serviceFor(1);
    const index = createSidebarIndexCache(db);
    const service = createSidebarIndexService({
      bb: {
        sdk: {
          environments: {
            async list() {
              return [
                {
                  id: "env_local",
                  projectId: "proj_main",
                  hostId: "host_local",
                  path: "/work/repo",
                  isGitRepo: true,
                  isWorktree: false,
                  branchName: "main",
                  name: null,
                  environmentProviderId: "local",
                  workspaceProvisionType: null,
                },
              ];
            },
          },
          projects: {
            async list() {
              return [
                {
                  id: "proj_main",
                  name: "Main",
                  sources: [{ path: "/work/repo", hostId: "host_local" }],
                },
              ];
            },
          },
          hosts: {
            async list() {
              return [
                {
                  id: "host_local",
                  name: "studio",
                  type: "persistent",
                  kind: "desktop",
                  os: { family: "macos", id: null, idLike: [], name: null, version: null },
                  machineProviderId: null,
                },
                {
                  id: "host_cloud",
                  name: "cloud-vm",
                  type: "ephemeral",
                  kind: "cloud",
                  os: { family: "linux", id: "ubuntu", idLike: ["debian"], name: null, version: null },
                  machineProviderId: "cloud-vm",
                },
              ];
            },
          },
        },
        log: { warn() {} },
      } as unknown as BbPluginApi,
      groups: {
        list() {
          return [];
        },
        assignments() {
          return {};
        },
      } as never,
      repoFacts: {
        async read() {
          return { facts: [], unavailableHostIds: [] };
        },
      } as never,
      index,
    });

    try {
      const descriptors = await service.readWorkspaceDescriptors();
      assert.equal(descriptors.localHostId, "host_local");
      assert.deepEqual(Object.keys(descriptors.hosts).sort(), [
        "host_cloud",
        "host_local",
      ]);
      assert.equal(descriptors.hosts.host_cloud?.type, "ephemeral");
      assert.equal(typeof descriptors.hosts.host_local?.icon, "string");
      assert.ok((descriptors.hosts.host_local?.icon?.length ?? 0) > 0);
      assert.equal(typeof descriptors.hosts.host_cloud?.icon, "string");
      assert.ok((descriptors.hosts.host_cloud?.icon?.length ?? 0) > 0);
      assert.notEqual(descriptors.hosts.host_local?.icon, descriptors.hosts.host_cloud?.icon);
    } finally {
      db.close();
    }
  });

  it("falls back cleanly when bb.sdk.hosts is absent", async () => {
    const { service, db } = serviceFor(1);
    try {
      const descriptors = await service.readWorkspaceDescriptors();
      assert.equal(Object.keys(descriptors.hosts).length, 0);
      assert.equal(descriptors.localHostId, null);
    } finally {
      db.close();
    }
  });
});
