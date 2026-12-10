import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

import {
  SIDEBAR_INDEX_MIGRATION,
  createSidebarIndexCache,
} from "../lib/agent/index-cache.ts";
import { worktreePlanDigest, type WorktreeSurvey } from "../lib/domain/worktree-removal.ts";
import {
  GROUP_ASSIGNMENT_MIGRATION,
  GROUP_MIGRATION,
  createGroupStore,
} from "../lib/stores/group-store.ts";
import {
  MANUAL_ORDER_MIGRATION,
  ORDER_REVISION_MIGRATION,
  ORDER_REVISION_SEED,
  createOrderStore,
} from "../lib/stores/order-store.ts";
import { createHarborAgentActions } from "../server/agent-actions.ts";
import { createFeatureGitOps } from "../server/feature/git-ops.ts";
import { createLifecycleService } from "../server/lifecycle-service.ts";
import { createProjectService } from "../server/project-service.ts";
import { createSidebarIndexService } from "../server/sidebar-index-service.ts";
import { createWorktreeRemovalService } from "../server/worktree-removal-service.ts";
import { SIDEBAR_CHANNEL } from "../lib/realtime-channels.ts";

describe("backend batching, single-flight coalescing, and token safety", () => {
  it("dedupes concurrent SidebarIndexService.refresh calls and coalesces post-write reads", async () => {
    const db = new Database(":memory:");
    db.exec(SIDEBAR_INDEX_MIGRATION);
    try {
      let projectListCalls = 0;
      let releaseFirst!: () => void;
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let projCount = 1;
      const bb = {
        sdk: {
          projects: {
            async list() {
              const snapshotCount = projCount;
              projectListCalls += 1;
              if (projectListCalls === 1) await firstGate;
              return Array.from({ length: snapshotCount }, (_, idx) => ({
                id: `proj_${idx}`,
                name: `App ${idx}`,
                sources: [],
              }));
            },
          },
          environments: {
            async list() {
              return [];
            },
          },
        },
        log: { warn() {} },
      } as unknown as BbPluginApi;

      const indexCache = createSidebarIndexCache(db);
      const service = createSidebarIndexService({
        bb,
        groups: { list: () => [], assignments: () => ({}) } as never,
        repoFacts: {
          async read() {
            return { facts: [], unavailableHostIds: [] };
          },
        } as never,
        index: indexCache,
      });

      const p1 = service.refresh();
      const p2 = service.refresh();
      // While the first read is in flight, mutate and ask for an afterWrite refresh.
      projCount = 2;
      const pAfterWrite = service.refresh({ afterWrite: true });

      releaseFirst();
      const [r1, r2, r3] = await Promise.all([p1, p2, pAfterWrite]);

      // One initial call + one coalesced trailing write-sync call (never 3 or 6 calls!).
      assert.equal(projectListCalls, 2);
      assert.equal(r1?.projects.length, 1);
      assert.equal(r2?.projects.length, 1);
      assert.equal(r3?.projects.length, 2);
      assert.equal(indexCache.read()?.projects.length, 2);
    } finally {
      db.close();
    }
  });

  it("coalesces ProjectService batch operations to one broadcast and one refresh", async () => {
    const db = new Database(":memory:");
    db.exec(GROUP_MIGRATION);
    db.exec(GROUP_ASSIGNMENT_MIGRATION);
    db.exec(MANUAL_ORDER_MIGRATION);
    db.exec(ORDER_REVISION_MIGRATION);
    db.prepare(ORDER_REVISION_SEED).run();
    try {
      const channels: string[] = [];
      let refreshes = 0;
      const projectNames = new Map([
        ["proj_a", "Alpha"],
        ["proj_b", "Beta"],
      ]);
      const bb = {
        log: { warn() {} },
        realtime: { publish: (ch: string) => channels.push(ch) },
        sdk: {
          projects: {
            get: async ({ projectId }: { projectId: string }) => ({
              id: projectId,
              name: projectNames.get(projectId) ?? projectId,
            }),
            update: async ({ projectId, name }: { projectId: string; name: string }) => {
              projectNames.set(projectId, name);
              return { id: projectId, name };
            },
          },
        },
      } as unknown as BbPluginApi;
      const service = createProjectService({
        bb,
        groups: createGroupStore(db),
        orders: createOrderStore(db),
        refreshIndex: async (opts) => {
          assert.equal(opts?.afterWrite, true);
          refreshes += 1;
        },
      });

      const created = await service.createGroups([{ name: "One" }, { name: "Two" }]);
      assert.equal(created.created.length, 2);
      assert.deepEqual(channels, [SIDEBAR_CHANNEL]);
      assert.equal(refreshes, 1);

      channels.length = 0;
      refreshes = 0;
      const g0 = created.created[0];
      const g1 = created.created[1];
      assert.ok(g0 && g1);
      const assigned = await service.assignProjectsToGroups([
        { projectId: "proj_a", groupId: g0.id },
        { projectId: "proj_b", groupId: g1.id },
      ]);
      assert.deepEqual(assigned.succeeded, ["proj_a", "proj_b"]);
      assert.deepEqual(channels, [SIDEBAR_CHANNEL]);
      assert.equal(refreshes, 1);

      channels.length = 0;
      refreshes = 0;
      const renamed = await service.renameProjects([
        { projectId: "proj_a", name: "Alpha 2" },
        { projectId: "proj_b", name: "Beta 2" },
      ]);
      assert.equal(renamed.renamed.length, 2);
      assert.equal(channels.length, 1);
      assert.equal(refreshes, 1);
    } finally {
      db.close();
    }
  });

  it("coalesces LifecycleService batchSettle broadcasts into a single publish", async () => {
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE thread_lifecycle (
        thread_id TEXT PRIMARY KEY,
        settled_at INTEGER,
        snoozed_until INTEGER,
        snoozed_at INTEGER,
        archived_thread_ids TEXT
      )
    `);
    try {
      let publishes = 0;
      let invalidations = 0;
      const bb = {
        log: { warn() {} },
        realtime: { publish: () => { publishes += 1; } },
        rpc: { experimental_invalidate: () => { invalidations += 1; } },
        sdk: {
          threads: {
            list: async () => [],
            archive: async () => {},
          },
        },
      } as unknown as BbPluginApi;

      const lifecycle = createLifecycleService({ bb, db });
      const res = await lifecycle.batchSettle(["thr_1", "thr_2", "thr_3"], true);
      assert.deepEqual(res.succeeded, ["thr_1", "thr_2", "thr_3"]);
      assert.equal(publishes, 1);
      assert.equal(invalidations, 1);
    } finally {
      db.close();
    }
  });

  it("uses one preview pass for token-confirmed deleteThreads and detects changed worktrees", async () => {
    let previewCalls = 0;
    let confirmCalls = 0;
    let dirtySurvey = false;
    let invalidateCalls = 0;
    let refreshAfterWrites = 0;

    const cleanSurvey: WorktreeSurvey = {
      path: "/worktrees/wt-1",
      hostId: "host_1",
      branch: "feat/x",
      bbOwned: true,
      gitWorktree: true,
      directoryExists: true,
      mainRepoPath: "/repos/app",
      changedFiles: 0,
      untrackedFiles: 0,
      aheadCommits: 0,
      baseRef: "origin/main",
      threads: 0,
      liveThreads: 0,
      openTerminals: 0,
    };

    const removal = createWorktreeRemovalService({
      bb: {
        sdk: {
          environments: {
            archiveThreads: async () => {},
            delete: async () => {},
          },
        },
      } as unknown as BbPluginApi,
      surveyWorktree: async () =>
        dirtySurvey ? { ...cleanSurvey, changedFiles: 3 } : cleanSurvey,
      removeWorktreeDirectory: async () => ({ directory: "removed", message: null }),
      invalidateFacts: () => {
        invalidateCalls += 1;
      },
    });

    const actions = createHarborAgentActions({
      bb: { realtime: { publish() {} }, sdk: {} } as unknown as BbPluginApi,
      projects: {} as never,
      lifecycle: {} as never,
      bulkDelete: {
        preview: async (ids) => {
          previewCalls += 1;
          return {
            token: "deltok_1",
            expiresAt: Date.now() + 60_000,
            included: ids.map((id) => ({ id, title: id, childCount: 0 })),
            skipped: [],
            rootCount: ids.length,
            childCount: 0,
            totalThreadCount: ids.length,
          };
        },
        confirm: async () => {
          confirmCalls += 1;
          return { deleted: ["thr_a"], skipped: [], failed: [] };
        },
      },
      removal,
      refreshIndex: async (opts) => {
        if (opts?.afterWrite) refreshAfterWrites += 1;
      },
    });

    const step1 = await actions.deleteThreads({
      threadIds: ["thr_a"],
      protectedThreadId: "thr_self",
      acknowledged: false,
    });
    assert.equal(step1.preview.token, "deltok_1");
    const step2 = await actions.deleteThreads({
      protectedThreadId: "thr_self",
      acknowledged: true,
      previewToken: "deltok_1",
    });
    assert.deepEqual(step2.result?.deleted, ["thr_a"]);
    assert.equal(previewCalls, 1);
    assert.equal(confirmCalls, 1);
    assert.equal(refreshAfterWrites, 1);

    // Worktree survey -> dirty change -> token confirms digest mismatch safely.
    const surveyed = await actions.surveyWorktrees(["env_1"]);
    assert.ok(surveyed.previewToken);
    dirtySurvey = true;
    const removed = await actions.removeWorktrees({
      deleteDirectory: true,
      force: true,
      acknowledged: true,
      previewToken: surveyed.previewToken,
    });
    assert.equal(removed.removedCount, 0);
    assert.equal(removed.failedCount, 1);
    assert.match(removed.items[0]?.reason ?? "", /changed/i);

    // Parallel batchRemove invalidates facts once across multiple environments.
    dirtySurvey = false;
    const batch = await removal.batchRemove({
      environmentIds: ["env_1", "env_2"],
      deleteDirectory: true,
    });
    assert.equal(batch.removedCount, 2);
    assert.equal(invalidateCalls, 1);
    assert.ok(worktreePlanDigest(cleanSurvey).length > 0);
  });

  it("queries multiple hosts concurrently in getFeatureGitStatus", async () => {
    const startedHosts: string[] = [];
    let releaseHost1!: () => void;
    const host1Gate = new Promise<void>((resolve) => {
      releaseHost1 = resolve;
    });
    const feature = {
      id: "f_1",
      name: "Multi Host",
      slug: "multi-host",
      state: "active" as const,
      position: 0,
      rootPath: "/f/multi",
      hostId: "host_1",
    };
    const gitOps = createFeatureGitOps({
      bb: {} as unknown as BbPluginApi,
      store: { adoptions: () => ({}) } as never,
      refLinks: { list: () => [] } as never,
      call: (async (_method: string, args: unknown, hostId: string) => {
        startedHosts.push(hostId);
        if (hostId === "host_1") await host1Gate;
        const entries = (args as { entries: { directory: string }[] }).entries;
        return {
          entries: entries.map((e) => ({
            directory: e.directory,
            branch: "feat/x",
            upstream: null,
            exists: true,
            stagedFiles: 0,
            unstagedFiles: 0,
            untrackedFiles: 0,
            changedFiles: 0,
            additions: 0,
            deletions: 0,
            aheadCommits: 0,
            behindCommits: 0,
            clean: true,
            lastCommitSubject: null,
            submodules: [],
          })),
        };
      }) as never,
      getCached: () => ({ features: [feature] }) as never,
      requireFeature: () => feature,
      membersOf: () => [
        {
          featureId: "f_1",
          directory: "repo-a",
          path: "/f/multi/repo-a",
          repository: "repo-a",
          repositoryPath: "/repos/a",
          branch: "feat/x",
          hostId: "host_1",
          role: "worktree",
        },
        {
          featureId: "f_1",
          directory: "repo-b",
          path: "/f/multi/repo-b",
          repository: "repo-b",
          repositoryPath: "/repos/b",
          branch: "feat/x",
          hostId: "host_2",
          role: "worktree",
        },
      ],
      createdBranchCount: () => 0,
      invalidate: () => {},
    });

    const pending = gitOps.getFeatureGitStatus("f_1");
    // Wait one tick so both hosts start before host_1 resolves.
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(startedHosts.sort(), ["host_1", "host_2"]);
    releaseHost1();
    const summary = await pending;
    assert.deepEqual(
      summary.repos.map((r) => r.directory),
      ["repo-a", "repo-b"],
    );
  });
});
