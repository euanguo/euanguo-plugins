import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import type { z } from "zod";
import { createAgentToolRegistry } from "../lib/agent/toolkit.ts";
import { registerReadTools, renderSidebarMap } from "../lib/agent/tools-read.ts";
import { registerWriteTools } from "../lib/agent/tools-write.ts";
import { registerDestructiveTools } from "../lib/agent/tools-destructive.ts";
import {
  SIDEBAR_INDEX_MIGRATION,
  SIDEBAR_INDEX_VERSION,
  createSidebarIndexCache,
  type SidebarIndex,
} from "../lib/agent/index-cache.ts";
import type { AgentToolDeps, HarborAgentActions } from "../lib/agent/actions.ts";

const CONTEXT = {
  threadId: "thr_1",
  projectId: "proj_main",
  signal: new AbortController().signal,
};

function index(): SidebarIndex {
  return {
    updatedAt: 1,
    projects: [
      { id: "proj_main", name: "sample-portal" },
      { id: "proj_other", name: "sample-cli" },
    ],
    groups: [{ id: "grp_work", name: "Work", icon: "Folder", position: 0 }],
    assignment: { proj_main: "grp_work" },
    environments: {
      env_wt: {
        id: "env_wt",
        projectId: "proj_main",
        hostId: "host_1",
        path: "/worktrees/app-wt",
        isGitRepo: true,
        isWorktree: true,
        branchName: "bb/thr_1",
        name: "the alias",
        providerId: null,
        workspaceDisplayKind: "managed-worktree",
      },
    },
    projectSources: {
      proj_main: { projectId: "proj_main", sourcePath: "/repos/app", sourceHostId: "host_1" },
    },
    repoFacts: {
      repoKeyByProject: { proj_main: "repo:remote:github.com/example/app" },
      sourceRepoKeyByProject: {
        proj_main: "repo:remote:github.com/example/app",
      },
      workspaceOwnership: {
        env_wt: {
          environmentId: "env_wt",
          claimedProjectId: "proj_main",
          ownerProjectId: "proj_main",
          workspaceKey: "ws:1",
          repoKey: "repo:remote:github.com/example/app",
          kind: "git-worktree",
          confidence: "local-repository",
          conflict: false,
        },
      },
      unseenWorkspaces: {},
      repos: [
        {
          key: "repo:remote:github.com/example/app",
          kind: "git-remote",
          name: "app",
          remoteUrl: "github.com/example/app",
          rootPath: "/repos/app",
          hostIds: ["host_1"],
          projectIds: ["proj_main"],
          workspaces: [
            {
              key: "ws:1",
              hostId: "host_1",
              path: "/worktrees/app-wt",
              rawPaths: ["/worktrees/app-wt"],
              environmentIds: ["env_wt"],
              projectIds: ["proj_main"],
              repoKey: "repo:remote:github.com/example/app",
              isMainWorktree: false,
              isLinkedWorktree: true,
              isNestedRepository: false,
              repositoryRoot: "/worktrees/app-wt",
            },
          ],
          unseenWorktrees: [
            {
              path: "/elsewhere/sandbox-repo",
              branch: "example-user/test",
              head: null,
              detached: false,
              prunable: false,
            },
          ],
          diagnostics: [],
        },
      ],
      diagnostics: [
        {
          code: "unseen-worktree",
          repoKey: "repo:remote:github.com/example/app",
          subjects: ["/elsewhere/sandbox-repo"],
          message: "app has 1 worktree that bb has no environment for.",
        },
      ],
      unavailableHostIds: [],
    },
  };
}

type Registration = {
  name: string;
  description: string;
  parameters: unknown;
  execute: (params: unknown, context: unknown) => Promise<string>;
};

function depsWith(overrides: Partial<HarborAgentActions> = {}): {
  deps: AgentToolDeps;
  calls: { name: string; args: unknown[] }[];
} {
  const calls: { name: string; args: unknown[] }[] = [];
  let current: SidebarIndex | null = index();

  const record = <T,>(name: string, answer: T) => async (...args: unknown[]): Promise<T> => {
    calls.push({ name, args });
    return answer;
  };

  const actions: HarborAgentActions = {
    deleteThreads:
      overrides.deleteThreads ??
      record("delete-threads", {
        preview: {
          token: "tok_1",
          expiresAt: 1000,
          included: [{ id: "thr_x", title: "Old thread", childCount: 1 }],
          skipped: [],
          rootCount: 1,
          childCount: 1,
          totalThreadCount: 2,
        },
        result: null,
      }),
    removeProject: overrides.removeProject ?? record("remove-project", true),
    deleteGroups:
      overrides.deleteGroups ??
      (async (groupIds) => {
        calls.push({ name: "delete-groups", args: [groupIds] });
        return { deleted: [...groupIds], notFound: [] };
      }),
    surveyWorktrees:
      overrides.surveyWorktrees ??
      (async (environmentIds) => {
        calls.push({ name: "survey-worktrees", args: [environmentIds] });
        return {
          items: environmentIds.map((environmentId) => ({
            environmentId,
            ok: true,
            survey: {
              path: `/worktrees/${environmentId}`,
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
            },
            plan: null,
            digest: `dig_${environmentId}`,
            dirty: false,
            blockedReason: null,
            error: null,
          })),
          previewToken: "wtok_1",
        };
      }),
    removeWorktrees:
      overrides.removeWorktrees ??
      (async (input) => {
        calls.push({ name: "remove-worktrees", args: [input] });
        const ids = input.environmentIds ?? ["env_wt"];
        return {
          items: ids.map((environmentId) => ({
            environmentId,
            status: "removed" as const,
            outcome: {
              ok: true,
              code: null,
              archivedThreads: true,
              environmentRemoved: true,
              directory: input.deleteDirectory ? ("removed" as const) : ("kept" as const),
              message: null,
            },
            reason: null,
          })),
          removedCount: ids.length,
          skippedCount: 0,
          failedCount: 0,
        };
      }),
    spawnThread: overrides.spawnThread ?? record("spawn", "thr_new"),
    renameProjects:
      overrides.renameProjects ??
      (async (items) => {
        calls.push({ name: "rename-projects", args: [items] });
        return {
          renamed: items.map((item) => ({ id: item.projectId, name: item.name })),
          failed: [],
        };
      }),
    settleThreads:
      overrides.settleThreads ??
      (async (threadIds, settled) => {
        calls.push({ name: "settle-threads", args: [threadIds, settled] });
        return { succeeded: [...threadIds], failed: [] };
      }),
    snoozeThreads:
      overrides.snoozeThreads ??
      (async (threadIds, until) => {
        calls.push({ name: "snooze-threads", args: [threadIds, until] });
        return { succeeded: [...threadIds], failed: [] };
      }),
    setThreadsPinned:
      overrides.setThreadsPinned ??
      (async (threadIds, pinned) => {
        calls.push({ name: "pin-threads", args: [threadIds, pinned] });
        return { succeeded: [...threadIds], failed: [] };
      }),
    renameThreads:
      overrides.renameThreads ??
      (async (items) => {
        calls.push({ name: "rename-threads", args: [items] });
        return { renamed: items.map((item) => item.threadId), failed: [] };
      }),
    assignProjectsToGroups:
      overrides.assignProjectsToGroups ??
      (async (items) => {
        calls.push({ name: "assign-groups", args: [items] });
        return { succeeded: items.map((item) => item.projectId), failed: [] };
      }),
    createGroups:
      overrides.createGroups ??
      (async (items) => {
        calls.push({ name: "create-groups", args: [items] });
        return {
          created: items.map((item, idx) => ({
            id: idx === 0 ? "grp_new" : `grp_new_${idx}`,
            name: item.name,
            icon: "Folder" as const,
            position: idx + 1,
          })),
          failed: [],
        };
      }),
    renameGroups:
      overrides.renameGroups ??
      (async (items) => {
        calls.push({ name: "rename-groups", args: [items] });
        return { succeeded: items.map((item) => item.groupId), failed: [] };
      }),
    setWorkspaceAliases:
      overrides.setWorkspaceAliases ??
      (async (items) => {
        calls.push({ name: "set-aliases", args: [items] });
        return {
          updated: items.map((item) => ({
            environmentId: item.environmentId,
            alias: item.alias,
          })),
          failed: [],
        };
      }),
  };

  return {
    calls,
    deps: {
      index: () => current,
      async refreshIndex() {
        if (current !== null) {
          current = { ...current, updatedAt: current.updatedAt + 1 };
        }
      },
      actions,
    },
  };
}

function registrationsFor(deps: AgentToolDeps): Registration[] {
  const registrations: Registration[] = [];
  const registry = createAgentToolRegistry({
    bb: {
      agents: {
        registerTool(registration: Registration) {
          registrations.push(registration);
        },
      },
    } as never,
    getTier: () => "full",
  });
  registerReadTools(registry, deps);
  registerWriteTools(registry, deps);
  registerDestructiveTools(registry, deps);
  return registrations;
}

const byName = (registrations: Registration[], name: string): Registration => {
  const found = registrations.find((registration) => registration.name === name);
  assert.ok(found, name);
  return found;
};

describe("the map an agent reads", () => {
  it("prints every id a write tool accepts and omits the obsolete edit footer", async () => {
    const { deps } = depsWith();
    const registrations = registrationsFor(deps);
    const text = await byName(registrations, "harbor_sidebar_map").execute({}, CONTEXT);

    assert.match(text, /proj_main/);
    assert.match(text, /grp_work/);
    assert.match(text, /env_wt/);
    assert.match(text, /"sample-portal"/);
    assert.match(text, /group "Work"/);
    assert.match(text, /branch "bb\/thr_1"/);
    assert.match(text, /alias "the alias"/);
    assert.match(text, /repository: app {2}git-remote {2}github\.com\/example\/app/);
    assert.match(text, /kind git-worktree/);
    assert.match(text, /no environment in bb/);
    assert.match(text, /\/elsewhere\/sandbox-repo/);
    assert.match(text, /\[unseen-worktree\]/);
    assert.doesNotMatch(text, /## What can be changed/);
  });

  it("says so rather than guessing when nothing has been read", async () => {
    const registrations = registrationsFor({ ...depsWith().deps, index: () => null });
    const text = await byName(registrations, "harbor_sidebar_map").execute({}, CONTEXT);
    assert.match(text, /has not read the sidebar structure yet/);
    assert.doesNotMatch(renderSidebarMap(index()), /harbor_project_set_group/);
  });

  it("hides Harbor feature container projects and their diagnostics from harbor_sidebar_map", () => {
    const base = index();
    const withContainer = {
      ...base,
      projects: [...base.projects, { id: "proj_features", name: "Features" }],
      featureProjectIds: ["proj_features"],
      repoFacts: {
        ...base.repoFacts,
        diagnostics: [
          ...base.repoFacts.diagnostics,
          {
            code: "multi-repo-project" as const,
            repoKey: "dir:harbor-features",
            subjects: ["proj_features", "dir:harbor-features"],
            message: "Internal container noise",
          },
        ],
      },
    };
    const rendered = renderSidebarMap(withContainer);
    assert.doesNotMatch(rendered, /proj_features/);
    assert.doesNotMatch(rendered, /Internal container noise/);
    assert.match(rendered, /proj_main/);
  });

  it("supports filters, concise auto-switching, refresh flag, and preserves Findings under OUTPUT_LIMIT", async () => {
    const { deps } = depsWith();
    const mapTool = byName(registrationsFor(deps), "harbor_sidebar_map");

    const filtered = await mapTool.execute({ group: "Work" }, CONTEXT);
    assert.match(filtered, /proj_main/);
    assert.doesNotMatch(filtered, /proj_other/);

    const onlyFindings = await mapTool.execute({ sections: ["findings"] }, CONTEXT);
    assert.match(onlyFindings, /## Findings/);
    assert.doesNotMatch(onlyFindings, /## Projects/);

    await mapTool.execute({ refresh: true }, CONTEXT);
    assert.equal(deps.index()?.updatedAt, 2);

    const largeIndex: SidebarIndex = {
      ...index(),
      projects: Array.from({ length: 40 }, (_, i) => ({
        id: `proj_${i}`,
        name: `project-${i}-${"x".repeat(120)}`,
      })),
      repoFacts: {
        ...index().repoFacts,
        unavailableHostIds: ["host_offline"],
        repos: Array.from({ length: 40 }, (_, i) => {
          const seedRepo = index().repoFacts.repos[0];
          assert.ok(seedRepo);
          return {
            ...seedRepo,
            key: `k_${i}`,
            name: `repo-${i}-${"y".repeat(300)}`,
            primaryProjectId: `proj_${i}`,
          };
        }),
        repoKeyByProject: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`proj_${i}`, `k_${i}`])),
      },
    };
    const autoConcise = renderSidebarMap(largeIndex);
    assert.match(autoConcise, /# Harbor sidebar \(concise\)/);
    assert.doesNotMatch(autoConcise, /repository:/);

    const largeDetailed = renderSidebarMap(largeIndex, { verbosity: "detailed" });
    assert.ok(largeDetailed.length <= 16_000, `expected <=16000 got ${largeDetailed.length}`);
    assert.match(largeDetailed, /## Findings/);
    assert.match(largeDetailed, /host_offline/);
  });
});

describe("consolidated sidebar organization tool", () => {
  it("files a project (by id or name) and refreshes what the next read sees", async () => {
    const { deps, calls } = depsWith();
    const organize = byName(registrationsFor(deps), "harbor_sidebar_organize");

    const answer = await organize.execute(
      { action: "project_set_group", project_id: "proj_main", group_id: "grp_work" },
      CONTEXT,
    );

    assert.deepEqual(calls, [
      { name: "assign-groups", args: [[{ projectId: "proj_main", groupId: "grp_work" }]] },
    ]);
    assert.match(answer, /Filed "sample-portal" under "Work"\./);
    assert.equal(deps.index()?.updatedAt, 2);

    const byNameAnswer = await organize.execute(
      {
        action: "project_set_group",
        assignments: [
          { project_id: "sample-portal", group_id: "Work" },
          { project_id: "sample-cli", group_id: null },
        ],
      },
      CONTEXT,
    );
    assert.match(byNameAnswer, /proj_main/);
    assert.match(byNameAnswer, /proj_other/);
  });

  it("unfiles a project with a null group", async () => {
    const { deps, calls } = depsWith();
    const organize = byName(registrationsFor(deps), "harbor_sidebar_organize");

    const answer = await organize.execute(
      { action: "project_set_group", project_id: "proj_other", group_id: null },
      CONTEXT,
    );

    assert.deepEqual(calls, [
      { name: "assign-groups", args: [[{ projectId: "proj_other", groupId: null }]] },
    ]);
    assert.match(answer, /under Ungrouped/);
  });

  it("refuses project or group ids that are gone", async () => {
    const { deps, calls } = depsWith();
    const organize = byName(registrationsFor(deps), "harbor_sidebar_organize");

    const missingProject = await organize.execute(
      { action: "project_set_group", project_id: "proj_gone", group_id: "grp_work" },
      CONTEXT,
    );
    assert.match(missingProject, /no bb project by that name or id/);

    const missingGroup = await organize.execute(
      { action: "project_set_group", project_id: "proj_main", group_id: "grp_gone" },
      CONTEXT,
    );
    assert.match(missingGroup, /no Harbor group by that name or id/);
    assert.deepEqual(calls, []);
  });

  it("creates and renames groups (single and batch) and handles refusal cleanly", async () => {
    const { deps, calls } = depsWith();
    const organize = byName(registrationsFor(deps), "harbor_sidebar_organize");

    const created = await organize.execute(
      { action: "group_create", name: "Work" },
      CONTEXT,
    );
    assert.match(created, /Created group grp_new "Work"\./);

    const renamed = await organize.execute(
      { action: "group_rename", group_id: "grp_work", name: "Day job" },
      CONTEXT,
    );
    assert.match(renamed, /Renamed "Work" to "Day job"\./);
    assert.deepEqual(calls[1], {
      name: "rename-groups",
      args: [[{ groupId: "grp_work", name: "Day job" }]],
    });

    const batchCreated = await organize.execute(
      { action: "group_create", group_names: ["Alpha", "Beta"] },
      CONTEXT,
    );
    assert.match(batchCreated, /Created grp_new "Alpha"/);
    assert.match(batchCreated, /Created grp_new_1 "Beta"/);

    const refused = await byName(
      registrationsFor(
        depsWith({
          createGroups: async (items) => ({
            created: [],
            failed: items.map((item) => ({ id: item.name, message: "Group limit reached." })),
          }),
        }).deps,
      ),
      "harbor_sidebar_organize",
    ).execute({ action: "group_create", name: "Work" }, CONTEXT);
    assert.match(refused, /Could not create a group named "Work"/);
  });

  it("sets and clears workspace aliases (single, batch, and by branch/alias) and rejects unknown targets", async () => {
    const { deps, calls } = depsWith();
    const organize = byName(registrationsFor(deps), "harbor_sidebar_organize");

    assert.match(
      await organize.execute(
        { action: "workspace_set_alias", environment_id: "env_wt", alias: "release" },
        CONTEXT,
      ),
      /Set the alias for \/worktrees\/app-wt to "release"\./,
    );
    assert.match(
      await organize.execute(
        { action: "workspace_set_alias", environment_id: "env_wt", alias: null },
        CONTEXT,
      ),
      /Cleared the alias for \/worktrees\/app-wt/,
    );
    assert.match(
      await organize.execute(
        { action: "workspace_set_alias", environment_id: "env_gone", alias: "x" },
        CONTEXT,
      ),
      /no worktree\/environment by that name or id/,
    );
    await organize.execute(
      {
        action: "workspace_set_alias",
        aliases: [{ environment_id: "bb/thr_1", alias: "hotfix" }],
      },
      CONTEXT,
    );
    assert.deepEqual(calls, [
      { name: "set-aliases", args: [[{ environmentId: "env_wt", alias: "release" }]] },
      { name: "set-aliases", args: [[{ environmentId: "env_wt", alias: null }]] },
      { name: "set-aliases", args: [[{ environmentId: "env_wt", alias: "hotfix" }]] },
    ]);
  });
});

describe("destructive two-step confirmation gates", () => {
  it("requires acknowledged true and runs real preview surveys for harbor_admin_delete", async () => {
    const { deps, calls } = depsWith();
    const del = byName(registrationsFor(deps), "harbor_admin_delete");

    const previewThread = await del.execute(
      { action: "thread_delete", thread_ids: ["thr_x"], acknowledged: false },
      CONTEXT,
    );
    assert.match(previewThread, /Preview token: tok_1/);
    assert.match(previewThread, /acknowledged true/);
    assert.equal(calls.length, 1);
    assert.equal(
      (calls[0]?.args[0] as { acknowledged: boolean } | undefined)?.acknowledged,
      false,
    );

    await del.execute(
      { action: "thread_delete", preview_token: "tok_1", acknowledged: true },
      CONTEXT,
    );
    assert.equal(
      (calls[1]?.args[0] as { previewToken?: string } | undefined)?.previewToken,
      "tok_1",
    );

    const previewProject = await del.execute(
      {
        action: "project_delete",
        project_id: "proj_main",
        expected_name: "sample-portal",
        acknowledged: false,
      },
      CONTEXT,
    );
    assert.match(previewProject, /acknowledged true/);

    const previewGroup = await del.execute(
      { action: "group_delete", group_ids: ["Work"], acknowledged: false },
      CONTEXT,
    );
    assert.match(previewGroup, /acknowledged true/);
    assert.match(previewGroup, /grp_work/);

    const previewWorktree = await del.execute(
      { action: "worktree_remove", environment_ids: ["env_wt"], acknowledged: false },
      CONTEXT,
    );
    assert.match(previewWorktree, /Preview token: wtok_1/);
    assert.match(previewWorktree, /acknowledged true/);
    // Only the read-only surveyWorktrees ran on preview; no mutations yet.
    assert.equal(calls.at(-1)?.name, "survey-worktrees");

    await del.execute(
      {
        action: "project_delete",
        project_id: "proj_main",
        expected_name: "sample-portal",
        acknowledged: true,
      },
      CONTEXT,
    );
    await del.execute(
      { action: "group_delete", group_ids: ["grp_work"], acknowledged: true },
      CONTEXT,
    );
    const removedWt = await del.execute(
      {
        action: "worktree_remove",
        environment_ids: ["env_wt"],
        delete_directory: true,
        force: true,
        preview_token: "wtok_1",
        acknowledged: true,
      },
      CONTEXT,
    );
    assert.match(removedWt, /1 removed, 0 skipped, 0 failed/);
    assert.deepEqual(
      calls.slice(3).map((call) => call.name),
      ["remove-project", "delete-groups", "remove-worktrees"],
    );
  });

  it("keeps a worktree directory unless the schema asks for deletion", () => {
    const { deps } = depsWith();
    const shape = (
      byName(registrationsFor(deps), "harbor_admin_delete")
        .parameters as z.ZodObject<z.ZodRawShape>
    ).shape;
    const deleteDirectory = shape.delete_directory as z.ZodDefault<z.ZodBoolean>;

    assert.equal(deleteDirectory.parse(undefined), false);
    assert.match(
      deleteDirectory.description ?? "",
      /directory is kept unless delete_directory is true/,
    );
  });
});

describe("holding the index where a synchronous callback can read it", () => {
  function cache() {
    const db = new Database(":memory:");
    db.exec(SIDEBAR_INDEX_MIGRATION);
    return { db, cache: createSidebarIndexCache(db) };
  }

  it("answers from memory once written and survives a reload", () => {
    const { db, cache: store } = cache();
    assert.equal(store.read(), null);
    store.write(index());
    assert.equal(store.read()?.projects.length, 2);

    const fresh = createSidebarIndexCache(db);
    assert.equal(fresh.read()?.projects[0]?.id, "proj_main");
    assert.equal(fresh.read()?.repoFacts.repos[0]?.name, "app");
  });

  it("discards rows with a mismatched version, bad json, or missing fields", () => {
    const { db, cache: store } = cache();
    store.write(index());
    db.prepare(`UPDATE sidebar_index SET version = ? WHERE id = 0`).run(
      SIDEBAR_INDEX_VERSION + 1,
    );
    assert.equal(createSidebarIndexCache(db).read(), null);

    store.write(index());
    db.prepare(`UPDATE sidebar_index SET payload = ? WHERE id = 0`).run("{not json");
    assert.equal(createSidebarIndexCache(db).read(), null);

    store.write(index());
    db.prepare(`UPDATE sidebar_index SET payload = ? WHERE id = 0`).run(
      JSON.stringify({ projects: [], groups: [] }),
    );
    assert.equal(createSidebarIndexCache(db).read(), null);
  });
});
