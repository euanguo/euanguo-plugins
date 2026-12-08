import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { buildEvolveDynamicInstructions } from "../bridge/runtime-context.ts";
import type { SyncProjectSnapshot } from "../bridge/sync-index-cache.ts";
import { computeProjectIdentity } from "../lib/domain/project-identity.ts";
import { worktreeRecordSchema } from "../lib/schemas/evolve.ts";
import { formatWorktreeLabel, matchesWorktreeFilter } from "../lib/ui/format.ts";
import {
  createEvolveRepoStore,
  EVOLVE_MIGRATIONS,
  type SqlDatabase,
} from "../server/db.ts";
import { createEvolveService } from "../server/evolve-service.ts";

describe("BB native worktree alias sync, display formatting & search", () => {
  const tempDirs: string[] = [];

  after(() => {
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("formats distinct alias + branch and deduplicates identical names", () => {
    const withAlias = formatWorktreeLabel({
      alias: "OAuth2 PKCE 重构",
      branch: "feat/oauth-pkce",
      path: "/work/acme-app-wt1",
    });
    assert.equal(withAlias.hasAlias, true);
    assert.equal(withAlias.primary, "OAuth2 PKCE 重构");
    assert.equal(withAlias.branch, "feat/oauth-pkce");
    assert.equal(withAlias.combined, "OAuth2 PKCE 重构 · feat/oauth-pkce");
    assert.equal(withAlias.folderName, "acme-app-wt1");

    const sameAsBranch = formatWorktreeLabel({
      alias: "main",
      branch: "main",
      path: "/work/acme-app",
    });
    assert.equal(sameAsBranch.hasAlias, false);
    assert.equal(sameAsBranch.primary, "main");
    assert.equal(sameAsBranch.combined, "main");

    const blankAlias = formatWorktreeLabel({
      alias: "   ",
      branch: "fix/cache-race",
      path: "/work/acme-app-fix",
    });
    assert.equal(blankAlias.hasAlias, false);
    assert.equal(blankAlias.primary, "fix/cache-race");
    assert.equal(blankAlias.combined, "fix/cache-race");

    const detachedWithFolder = formatWorktreeLabel({
      alias: null,
      branch: null,
      path: "/work/detached-env",
    });
    assert.equal(detachedWithFolder.hasAlias, false);
    assert.equal(detachedWithFolder.primary, "detached-env");
    assert.equal(detachedWithFolder.combined, "detached-env");
    assert.equal(detachedWithFolder.folderName, "detached-env");

    const noMetadata = formatWorktreeLabel({
      alias: null,
      branch: null,
      path: null,
    });
    assert.equal(noMetadata.hasAlias, false);
    assert.equal(noMetadata.primary, "HEAD");
    assert.equal(noMetadata.combined, "HEAD");
  });

  it("filters worktrees across alias, branch, and filesystem path", () => {
    const wt = {
      alias: "订单通知改造",
      branch: "feat/order-alerts",
      path: "/work/wt-alerts",
    };
    assert.equal(matchesWorktreeFilter(wt, "订单通知"), true);
    assert.equal(matchesWorktreeFilter(wt, "order-alerts"), true);
    assert.equal(matchesWorktreeFilter(wt, "wt-alerts"), true);
    assert.equal(matchesWorktreeFilter(wt, "billing"), false);
  });

  it("persists, preserves on omitted alias, and clears worktree alias in SQLite", () => {
    const tempRoot = mkdtempSync(path.join(os.tmpdir(), "evolve-wt-alias-db-"));
    tempDirs.push(tempRoot);
    const db = new DatabaseSync(path.join(tempRoot, "evolve.db"));
    for (const stmt of EVOLVE_MIGRATIONS) {
      db.exec(stmt);
    }
    const store = createEvolveRepoStore(db as unknown as SqlDatabase);

    const parsedSchema = worktreeRecordSchema.parse({
      worktreeKey: "wt_1",
      projectKey: "proj_1",
      hostId: "host_local",
      environmentId: "env_1",
      path: "/work/acme-app-wt1",
      branch: "feat/oauth-pkce",
      isMainWorktree: false,
      lastSeenAt: Date.now(),
      codegraphStatus: "unindexed",
      codegraphNodeCount: 0,
      codegraphEdgeCount: 0,
      codegraphFileCount: 0,
      codegraphUpdatedAt: null,
      codegraphError: null,
    });
    assert.equal(parsedSchema.alias, null);

    store.upsertProject({
      projectKey: "proj_1",
      displayName: "acme-app",
      bbProjectId: "bb_proj_1",
      identitySource: "git-remote",
      normalizedRemote: "github.com/example/acme-app",
      commonDir: "/work/acme-app/.git",
      evolveRoot: path.join(tempRoot, "ext-proj-1"),
    });

    // 1. Explicit alias insert
    store.upsertWorktree({
      worktreeKey: "wt_1",
      projectKey: "proj_1",
      hostId: "host_local",
      environmentId: "env_1",
      alias: "OAuth2 PKCE 重构",
      path: "/work/acme-app-wt1",
      branch: "feat/oauth-pkce",
      isMainWorktree: false,
    });
    assert.equal(store.findWorktreeByKey("wt_1")?.alias, "OAuth2 PKCE 重构");
    assert.equal(
      store.findWorktreeByEnvironmentId("env_1")?.branch,
      "feat/oauth-pkce",
    );

    // 2. Omitted alias (`undefined`) preserves stored alias
    store.upsertWorktree({
      worktreeKey: "wt_1",
      projectKey: "proj_1",
      hostId: "host_local",
      environmentId: null,
      path: "/work/acme-app-wt1",
      branch: "feat/oauth-pkce",
      isMainWorktree: false,
    });
    assert.equal(store.listWorktrees("proj_1")[0]?.alias, "OAuth2 PKCE 重构");

    // 3. Explicit null/whitespace clears alias
    store.upsertWorktree({
      worktreeKey: "wt_1",
      projectKey: "proj_1",
      hostId: "host_local",
      environmentId: "env_1",
      alias: "   ",
      path: "/work/acme-app-wt1",
      branch: "feat/oauth-pkce",
      isMainWorktree: false,
    });
    assert.equal(store.findWorktreeByKey("wt_1")?.alias, null);
    db.close();
  });

  it("injects formatted alias · branch into dynamic runtime instructions", () => {
    const snap: SyncProjectSnapshot = {
      projectKey: "proj_acme",
      displayName: "acme-app",
      customDisplayName: null,
      bbProjectId: "bb_proj_acme",
      identitySource: "git-remote",
      topology: "single-repo",
      normalizedRemote: "github.com/example/acme-app",
      commonDir: "/work/acme-app/.git",
      evolveRoot: "/tmp/ext-acme",
      customEvolveRoot: null,
      overlays: [],
      topConstraints: [],
      wikiConstraints: [],
      openSessions: [],
      pendingCandidatesCount: 0,
      memoryCount: 0,
      wikiCount: 0,
      worktrees: [],
      members: [],
      updatedAt: Date.now(),
    };

    const withAlias = buildEvolveDynamicInstructions({
      snapshot: snap,
      projectName: "acme-app",
      environmentPath: "/work/acme-app-wt1",
      branchName: "feat/oauth-pkce",
      worktreeAlias: "OAuth2 PKCE 重构",
      budgetChars: 4000,
      maxMemories: 10,
    });
    assert.match(
      withAlias.instructions,
      /- Active Worktree: `OAuth2 PKCE 重构 · feat\/oauth-pkce` @ `\/work\/acme-app-wt1`\./,
    );

    const sameAlias = buildEvolveDynamicInstructions({
      snapshot: snap,
      projectName: "acme-app",
      environmentPath: "/work/acme-app",
      branchName: "main",
      worktreeAlias: "main",
      budgetChars: 4000,
      maxMemories: 10,
    });
    assert.match(
      sameAlias.instructions,
      /- Active Worktree: `main` @ `\/work\/acme-app`\./,
    );
  });

  it("syncBbProjects & syncWorktreeAliasesFromBb separate env.name alias from env.branchName", async () => {
    const tempRoot = mkdtempSync(path.join(os.tmpdir(), "evolve-wt-alias-svc-"));
    tempDirs.push(tempRoot);
    const pluginDataDir = path.join(tempRoot, "plugin-data");
    mkdirSync(pluginDataDir, { recursive: true });
    const db = new DatabaseSync(path.join(pluginDataDir, "evolve.db"));
    for (const stmt of EVOLVE_MIGRATIONS) {
      db.exec(stmt);
    }

    let currentAlias: string | null = "OAuth2 PKCE 重构";
    let currentBranch: string | null = "feat/oauth-pkce";
    const envPath = path.join(tempRoot, "acme-app-wt1");

    const kvStore = new Map<string, unknown>();
    const mockBb = {
      pluginId: "evolve",
      log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
      server: { experimental_dataDir: pluginDataDir },
      storage: {
        kv: {
          get: async <T>(k: string) => kvStore.get(k) as T | undefined,
          set: async (k: string, v: unknown) => {
            kvStore.set(k, v);
          },
        },
      },
      realtime: { publish: () => {} },
      hosts: {
        experimental_client: () => ({
          call: async () => {
            throw new Error("Offline host in unit test");
          },
        }),
      },
      sdk: {
        hosts: { list: async () => [] },
        projects: {
          list: async () => [
            {
              id: "bb_proj_acme",
              name: "acme-app",
              kind: "standard",
              gitRemoteUrl: "git@github.com:example/acme-app.git",
              sources: [{ hostId: "host_local", path: envPath, isDefault: true }],
            },
          ],
          get: async () => null,
        },
        environments: {
          list: async () => [
            {
              id: "env_wt1",
              projectId: "bb_proj_acme",
              hostId: "host_local",
              name: currentAlias,
              branchName: currentBranch,
              path: envPath,
              status: "ready",
              workspaceProvisionType: "managed-worktree",
            },
          ],
          get: async () => ({
            id: "env_wt1",
            projectId: "bb_proj_acme",
            hostId: "host_local",
            name: currentAlias,
            branchName: currentBranch,
            path: envPath,
            status: "ready",
            workspaceProvisionType: "managed-worktree",
          }),
        },
        threads: { get: async () => null },
      },
    } as unknown as BbPluginApi;

    const service = createEvolveService({
      bb: mockBb,
      db: db as unknown as SqlDatabase,
    });

    const syncRes = await service.syncBbProjects();
    assert.equal(syncRes.syncedEnvironments, 1);

    const expectedIdentity = computeProjectIdentity({
      bbProjectId: "bb_proj_acme",
      bbProjectName: "acme-app",
      workspaceProvisionType: "managed-worktree",
      bbProjectRemote: "git@github.com:example/acme-app.git",
      environmentPath: envPath,
    });

    const wtsAfterSync = service.store.listWorktrees(expectedIdentity.projectKey);
    assert.equal(wtsAfterSync.length, 1);
    assert.equal(wtsAfterSync[0]?.alias, "OAuth2 PKCE 重构");
    assert.equal(wtsAfterSync[0]?.branch, "feat/oauth-pkce");

    // Simulate Harbor renaming the worktree alias without triggering syncBbProjects
    currentAlias = "结算流程重构";
    currentBranch = "feat/checkout-v2";
    const detail = await service.getProjectDetail(expectedIdentity.projectKey);
    assert.equal(detail.worktrees[0]?.alias, "结算流程重构");
    assert.equal(detail.worktrees[0]?.branch, "feat/checkout-v2");
    assert.match(
      detail.effectivePreview.instructions,
      /结算流程重构 · feat\/checkout-v2/,
    );

    // Clearing alias in BB updates back to null cleanly
    currentAlias = null;
    const patchedCount = await service.syncWorktreeAliasesFromBb({
      projectKey: expectedIdentity.projectKey,
      maxAgeMs: 0,
    });
    assert.equal(patchedCount, 1);
    assert.equal(
      service.store.listWorktrees(expectedIdentity.projectKey)[0]?.alias,
      null,
    );
    db.close();
  });
});
