import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import Database from "better-sqlite3";

import {
  SIDEBAR_INDEX_MIGRATION,
  createSidebarIndexCache,
} from "../lib/agent/index-cache.ts";
import {
  isCallerDisconnectOrAbortError,
  isTransientLoopbackError,
  retryIdempotentSdkRead,
} from "../server/loopback-retry.ts";
import { readSettledThreads } from "../server/rpc/sidebar.ts";
import { workspaceHandlers } from "../server/rpc/workspaces.ts";
import { createSidebarIndexService } from "../server/sidebar-index-service.ts";
import { createThreadReader } from "../server/thread-reader.ts";
import type { RecoverySdkThreadRow } from "../server/thread-rows.ts";

function makeConnResetError(): TypeError {
  return new TypeError("fetch failed", {
    cause: Object.assign(new Error("connect ECONNRESET 127.0.0.1:38886"), {
      code: "ECONNRESET",
    }),
  });
}

function makeEnvRow(id = "env_primary") {
  return {
    id,
    projectId: "proj_sample0001",
    hostId: "host_sample01",
    path: "/work/acme-app",
    isGitRepo: true,
    isWorktree: false,
    branchName: "main",
    name: null,
    environmentProviderId: "local",
    workspaceProvisionType: null,
  };
}

function makeProjectRow(id = "proj_sample0001") {
  return {
    id,
    name: "acme-app",
    sources: [{ path: "/work/acme-app", hostId: "host_sample01", isDefault: true }],
  };
}

function makeArchivedThread(id = "thr_sample0001"): RecoverySdkThreadRow {
  return {
    id,
    projectId: "proj_sample0001",
    title: "Settled thread",
    titleFallback: null,
    parentThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "codex",
    status: "idle",
    hasPendingInteraction: false,
    pinnedAt: null,
    pinSortKey: null,
    archivedAt: Date.now(),
    deletedAt: null,
    runtime: { displayStatus: "idle" },
    visibility: "visible",
    environmentId: "env_primary",
    environmentName: "main",
    environmentBranchName: "main",
    environmentProviderId: "local",
    environmentHostId: "host_sample01",
    environmentWorkspaceDisplayKind: "other",
    lastReadAt: null,
    latestAttentionAt: 0,
    createdAt: 1,
    updatedAt: 2,
    activity: {
      activeWorkflowCount: 0,
      activeBackgroundAgentCount: 0,
      activeBackgroundCommandCount: 0,
      activePlanModeCount: 0,
    },
  };
}

function makeWorkspaceFixture(options: {
  environmentsList: () => Promise<unknown[]>;
  projectsList: () => Promise<unknown[]>;
  hostsList?: () => Promise<unknown[]>;
  now?: () => number;
}) {
  const warns: string[] = [];
  const debugs: string[] = [];
  const bb = {
    sdk: {
      environments: { list: options.environmentsList },
      projects: { list: options.projectsList },
      ...(options.hostsList ? { hosts: { list: options.hostsList } } : {}),
    },
    log: {
      warn(msg: string) {
        warns.push(msg);
      },
      debug(msg: string) {
        debugs.push(msg);
      },
    },
  } as unknown as BbPluginApi;

  const db = new Database(":memory:");
  db.exec(SIDEBAR_INDEX_MIGRATION);
  const index = createSidebarIndexCache(db);
  const disposeController = new AbortController();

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
              hostId: "host_sample01",
              path: "/work/acme-app",
              realPath: "/work/acme-app",
              isDirectory: true,
              isMainWorktree: true,
              isLinkedWorktree: false,
              isNestedRepository: false,
              repositoryRoot: "/work/acme-app",
              commonDir: "/work/acme-app/.git",
              remoteUrl: null,
              worktrees: [],
            },
          ],
          unavailableHostIds: [],
        };
      },
    } as never,
    index,
    signal: disposeController.signal,
    retry: { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5, jitterRatio: 0 },
    warnWindowMs: 60_000,
    now: options.now,
  });

  const handlers = workspaceHandlers({
    bb,
    projects: new Proxy({}, { get: () => async () => undefined }) as never,
    harborAgentActions: new Proxy({}, { get: () => () => undefined }) as never,
    readWorkspaceDescriptors: service.readWorkspaceDescriptors,
    refreshSidebarIndex: service.refresh,
    refreshAndReadDescriptors: service.refreshAndReadDescriptors,
    removal: new Proxy({}, { get: () => async () => undefined }) as never,
    signal: disposeController.signal,
    retry: { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5, jitterRatio: 0 },
  });

  return {
    bb,
    db,
    warns,
    debugs,
    service,
    handlers,
    dispose() {
      disposeController.abort(new Error("disposed"));
      db.close();
    },
  };
}

describe("harbor loopback resilience", () => {
  it("deduplicates single and concurrent getWorkspaceState calls to 1 list fan-out", async () => {
    let envCalls = 0;
    let projCalls = 0;
    let hostCalls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const fixture = makeWorkspaceFixture({
      environmentsList: async () => {
        envCalls += 1;
        await gate;
        return [makeEnvRow()];
      },
      projectsList: async () => {
        projCalls += 1;
        return [makeProjectRow()];
      },
      hostsList: async () => {
        hostCalls += 1;
        return [];
      },
    });

    try {
      const pending = [
        fixture.handlers.getWorkspaceState({}),
        fixture.handlers.getWorkspaceState({}),
        fixture.handlers.getWorkspaceState({}),
      ];
      release();
      const results = await Promise.all(pending);
      assert.equal(envCalls, 1);
      assert.equal(projCalls, 1);
      assert.equal(hostCalls, 1);
      for (const result of results) {
        assert.ok(result.paths.environments.env_primary);
        assert.ok(result.paths.projects.proj_sample0001);
      }
      assert.equal(fixture.warns.length, 0);
    } finally {
      fixture.dispose();
    }
  });

  it("retries transient ECONNRESET on environments.list and projects.list with zero warns", async () => {
    let envCalls = 0;
    let projCalls = 0;
    const fixture = makeWorkspaceFixture({
      environmentsList: async () => {
        envCalls += 1;
        if (envCalls === 1) throw makeConnResetError();
        return [makeEnvRow()];
      },
      projectsList: async () => {
        projCalls += 1;
        if (projCalls === 1) throw makeConnResetError();
        return [makeProjectRow()];
      },
    });

    try {
      const state = await fixture.handlers.getWorkspaceState({});
      assert.equal(envCalls, 2);
      assert.equal(projCalls, 2);
      assert.ok(state.paths.environments.env_primary);
      assert.ok(state.paths.projects.proj_sample0001);
      assert.equal(fixture.warns.length, 0);
    } finally {
      fixture.dispose();
    }
  });

  it("degrades gracefully on sustained ECONNRESET or disconnect and rate-limits warns to 1 per 60s", async () => {
    let failMode: "none" | "econnreset" | "disconnect" = "none";
    let fakeNow = 1_000_000;

    const fixture = makeWorkspaceFixture({
      environmentsList: async () => {
        if (failMode === "econnreset") throw makeConnResetError();
        if (failMode === "disconnect") {
          throw "Client connection prematurely closed.";
        }
        return [makeEnvRow()];
      },
      projectsList: async () => {
        if (failMode === "econnreset") throw makeConnResetError();
        if (failMode === "disconnect") {
          throw "Client connection prematurely closed.";
        }
        return [makeProjectRow()];
      },
      now: () => fakeNow,
    });

    try {
      const warm = await fixture.handlers.getWorkspaceState({});
      assert.ok(warm.paths.environments.env_primary);

      failMode = "econnreset";
      const degraded1 = await fixture.handlers.getWorkspaceState({});
      assert.ok(degraded1.paths.environments.env_primary);
      assert.equal(fixture.warns.length, 1);

      fakeNow += 10_000;
      const degraded2 = await fixture.handlers.getWorkspaceState({});
      assert.ok(degraded2.paths.environments.env_primary);
      assert.equal(fixture.warns.length, 1);
      assert.ok(fixture.debugs.length >= 1);

      failMode = "disconnect";
      const disconnected = await fixture.handlers.getWorkspaceState({});
      assert.ok(disconnected.paths.environments.env_primary);
      assert.equal(fixture.warns.length, 1);

      // readSettledThreads also falls back to last known settled rows and rate-limits warns.
      let threadFail = false;
      const settledWarns: string[] = [];
      const settledDebugs: string[] = [];
      const bbForThreads = {
        sdk: {
          threads: {
            async list() {
              if (threadFail) throw makeConnResetError();
              return [makeArchivedThread("thr_sample0001")];
            },
          },
          hosts: { async list() { return []; } },
        },
        log: {
          warn(msg: string) {
            settledWarns.push(msg);
          },
          debug(msg: string) {
            settledDebugs.push(msg);
          },
        },
      } as unknown as BbPluginApi;
      const reader = createThreadReader(bbForThreads, {
        retry: { maxRetries: 1, baseDelayMs: 1, maxDelayMs: 2, jitterRatio: 0 },
      });
      const rows = () => [
        {
          threadId: "thr_sample0001",
          settledAt: fakeNow - 1_000,
          snoozedUntil: null,
          snoozedAt: null,
          archivedThreadIds: [],
        },
      ];
      const settledOk = await readSettledThreads(bbForThreads, rows, reader, {
        warnWindowMs: 60_000,
        now: () => fakeNow,
      });
      assert.equal(settledOk.threads.length, 1);

      threadFail = true;
      const settledFallback1 = await readSettledThreads(bbForThreads, rows, reader, {
        warnWindowMs: 60_000,
        now: () => fakeNow,
      });
      const settledFallback2 = await readSettledThreads(bbForThreads, rows, reader, {
        warnWindowMs: 60_000,
        now: () => fakeNow + 1_000,
      });
      assert.equal(settledFallback1.threads.length, 1);
      assert.equal(settledFallback2.threads.length, 1);
      assert.equal(settledWarns.length, 1);
      assert.ok(settledDebugs.length >= 1);
    } finally {
      fixture.dispose();
    }
  });

  it("does not swallow genuine non-network programming errors", async () => {
    const bug = new TypeError("Cannot read properties of null (reading 'sources')");
    assert.equal(isTransientLoopbackError(bug), false);
    assert.equal(isCallerDisconnectOrAbortError(bug), false);

    let attempts = 0;
    await assert.rejects(
      () =>
        retryIdempotentSdkRead(
          async () => {
            attempts += 1;
            throw bug;
          },
          { baseDelayMs: 1, maxDelayMs: 2, jitterRatio: 0 },
        ),
      (err: unknown) => err === bug,
    );
    assert.equal(attempts, 1);

    const fixture = makeWorkspaceFixture({
      environmentsList: async () => {
        throw bug;
      },
      projectsList: async () => [makeProjectRow()],
    });
    try {
      await assert.rejects(
        async () => fixture.handlers.getWorkspaceState({}),
        (err: unknown) => err === bug,
      );
    } finally {
      fixture.dispose();
    }
  });

  it("does not resurrect un-settled threads on ECONNRESET after settle list clears", async () => {
    let failArchived = false;
    const bbForThreads = {
      sdk: {
        threads: {
          async list() {
            if (failArchived) throw makeConnResetError();
            return [makeArchivedThread("thr_sample0001")];
          },
        },
        hosts: { async list() { return []; } },
      },
      log: { warn() {}, debug() {} },
    } as unknown as BbPluginApi;
    const reader = createThreadReader(bbForThreads, {
      retry: { maxRetries: 1, baseDelayMs: 1, maxDelayMs: 2, jitterRatio: 0 },
    });
    let currentRows = [
      {
        threadId: "thr_sample0001",
        settledAt: 1_000_000 - 1_000,
        snoozedUntil: null,
        snoozedAt: null,
        archivedThreadIds: [],
      },
    ];
    const warm = await readSettledThreads(
      bbForThreads,
      () => currentRows,
      reader,
      { now: () => 1_000_000 },
    );
    assert.equal(warm.threads.length, 1);

    // Un-settle thr_sample0001, settle thr_sample0002, then simulate ECONNRESET.
    currentRows = [
      {
        threadId: "thr_sample0002",
        settledAt: 1_000_000 - 500,
        snoozedUntil: null,
        snoozedAt: null,
        archivedThreadIds: [],
      },
    ];
    failArchived = true;
    const degradedFiltered = await readSettledThreads(
      bbForThreads,
      () => currentRows,
      reader,
      { now: () => 1_000_000 },
    );
    assert.deepEqual(degradedFiltered.threads, []);

    // When settled list becomes empty, cached snapshot is cleared too.
    currentRows = [];
    const cleared = await readSettledThreads(
      bbForThreads,
      () => currentRows,
      reader,
      { now: () => 1_000_000 },
    );
    assert.deepEqual(cleared.threads, []);
  });

  it("preserves previously known hosts when hosts.list fails alone", async () => {
    let failHosts = false;
    const fixture = makeWorkspaceFixture({
      environmentsList: async () => [makeEnvRow()],
      projectsList: async () => [makeProjectRow()],
      hostsList: async () => {
        if (failHosts) throw makeConnResetError();
        return [
          {
            id: "host_sample01",
            name: "sample-host",
            type: "persistent",
            status: "online",
            kind: "desktop",
            os: { family: "macos", id: null, idLike: [], name: null, version: null },
            machineProviderId: null,
          },
        ];
      },
    });
    try {
      const warm = await fixture.handlers.getWorkspaceState({});
      assert.ok(warm.paths.hosts?.host_sample01);

      failHosts = true;
      const degradedHosts = await fixture.handlers.getWorkspaceState({});
      assert.ok(degradedHosts.paths.hosts?.host_sample01);
      assert.equal(degradedHosts.paths.hosts?.host_sample01?.name, "sample-host");
    } finally {
      fixture.dispose();
    }
  });

  it("handles AggregateError dual-stack errors and never swallows SQLite abort", async () => {
    const dualStackErr = new TypeError("fetch failed", {
      cause: new AggregateError(
        [
          Object.assign(new Error("connect ECONNREFUSED ::1:38886"), {
            code: "ECONNREFUSED",
          }),
          Object.assign(new Error("connect ECONNRESET 127.0.0.1:38886"), {
            code: "ECONNRESET",
          }),
        ],
        "",
      ),
    });
    assert.equal(isTransientLoopbackError(dualStackErr), true);

    const sqliteAbort = new Error("SQLite: callback requested query abort");
    assert.equal(isCallerDisconnectOrAbortError(sqliteAbort), false);
    assert.equal(isTransientLoopbackError(sqliteAbort), false);

    let envCalls = 0;
    const fixture = makeWorkspaceFixture({
      environmentsList: async () => {
        envCalls += 1;
        if (envCalls === 1) throw dualStackErr;
        return [makeEnvRow()];
      },
      projectsList: async () => [makeProjectRow()],
    });
    try {
      const state = await fixture.handlers.getWorkspaceState({});
      assert.equal(envCalls, 2);
      assert.ok(state.paths.environments.env_primary);
    } finally {
      fixture.dispose();
    }

    let sqliteAttempts = 0;
    await assert.rejects(
      () =>
        retryIdempotentSdkRead(
          async () => {
            sqliteAttempts += 1;
            throw sqliteAbort;
          },
          { baseDelayMs: 1, maxDelayMs: 2, jitterRatio: 0 },
        ),
      (err: unknown) => err === sqliteAbort,
    );
    assert.equal(sqliteAttempts, 1);
  });
});
