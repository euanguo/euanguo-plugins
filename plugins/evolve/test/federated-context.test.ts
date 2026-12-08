import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import { inferSuggestedTargetProjectKey } from "../bridge/closeout-pipeline.ts";
import {
  buildEvolveDynamicInstructions,
  type FederatedMemberContextInput,
} from "../bridge/runtime-context.ts";
import {
  ProjectSyncIndexCache,
  type SyncProjectSnapshot,
} from "../bridge/sync-index-cache.ts";
import { EVOLVE_MIGRATIONS, createEvolveRepoStore, type SqlDatabase } from "../server/db.ts";

function makeSnapshot(overrides: Partial<SyncProjectSnapshot> & { projectKey: string; displayName: string }): SyncProjectSnapshot {
  return {
    customDisplayName: null,
    bbProjectId: null,
    identitySource: "git-remote",
    topology: "single-repo",
    normalizedRemote: null,
    commonDir: null,
    evolveRoot: `/tmp/${overrides.projectKey}`,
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
    ...overrides,
  };
}

describe("federated composite-workspace context & candidate attribution", () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "evolve-fed-"));
  after(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("builds two-tier federated instructions with [dirName] attribution, excluding reference rules & muted repos", () => {
    const webSnap = makeSnapshot({
      projectKey: "acme-web-111111111111",
      displayName: "acme-web",
      overlays: [
        {
          id: "ov_web_1",
          title: "React 状态约束",
          content: "禁止在组件渲染期内直接触发 RPC 调用",
          enabled: true,
          priority: 90,
          scopePaths: [],
          sourceCandidateId: null,
          updatedAt: 1,
        },
      ],
      wikiConstraints: [
        {
          id: "wiki_web_auth",
          title: "前端鉴权约定",
          snippet: "统一走 session token 自动续期机制",
        },
      ],
      topConstraints: [],
      worktrees: [
        {
          worktreeKey: "wt_web",
          projectKey: "acme-web-111111111111",
          hostId: "local",
          environmentId: null,
          alias: null,
          path: "/work/task-1/acme-web",
          branch: "feat/task-1",
          isMainWorktree: false,
          lastSeenAt: 1,
          codegraphStatus: "ready",
          codegraphNodeCount: 10,
          codegraphEdgeCount: 20,
          codegraphFileCount: 5,
          codegraphUpdatedAt: 1,
          codegraphError: null,
        },
      ],
    });

    const apiSnap = makeSnapshot({
      projectKey: "acme-api-222222222222",
      displayName: "acme-api",
      overlays: [
        {
          id: "ov_api_1",
          title: "API 幂等约束",
          content: "支付回调端点必须做幂等键校验",
          enabled: true,
          priority: 95,
          scopePaths: [],
          sourceCandidateId: null,
          updatedAt: 1,
        },
      ],
    });

    const refSnap = makeSnapshot({
      projectKey: "acme-sdk-333333333333",
      displayName: "acme-sdk",
      overlays: [
        {
          id: "ov_sdk_ref",
          title: "SDK 内部参考规范",
          content: "REF_ONLY_SHOULD_NOT_AUTO_INJECT",
          enabled: true,
          priority: 80,
          scopePaths: [],
          sourceCandidateId: null,
          updatedAt: 1,
        },
      ],
    });

    const mutedSnap = makeSnapshot({
      projectKey: "legacy-lib-444444444444",
      displayName: "legacy-lib",
      overlays: [
        {
          id: "ov_muted",
          title: "Legacy Muted",
          content: "MUTED_SHOULD_NOT_APPEAR",
          enabled: true,
          priority: 80,
          scopePaths: [],
          sourceCandidateId: null,
          updatedAt: 1,
        },
      ],
    });

    const wsSnap = makeSnapshot({
      projectKey: "task-1-aaaaaaaaaaaa",
      displayName: "task-1",
      identitySource: "directory",
      topology: "composite-workspace",
      overlays: [
        {
          id: "ov_ws_1",
          title: "跨仓联调协议",
          content: "orderId 字段前后端统一使用 string 类型",
          enabled: true,
          priority: 85,
          scopePaths: [],
          sourceCandidateId: null,
          updatedAt: 1,
        },
      ],
    });

    const federatedMembers: FederatedMemberContextInput[] = [
      {
        dirName: "acme-web",
        memberProjectKey: webSnap.projectKey,
        memberDisplayName: "acme-web",
        mountKind: "dir",
        effectiveRole: "primary",
        enabled: true,
        snapshot: webSnap,
      },
      {
        dirName: "acme-api",
        memberProjectKey: apiSnap.projectKey,
        memberDisplayName: "acme-api",
        mountKind: "dir",
        effectiveRole: "primary",
        enabled: true,
        snapshot: apiSnap,
      },
      {
        dirName: "acme-sdk",
        memberProjectKey: refSnap.projectKey,
        memberDisplayName: "acme-sdk",
        mountKind: "symlink",
        effectiveRole: "reference",
        enabled: true,
        snapshot: refSnap,
      },
      {
        dirName: "legacy-lib",
        memberProjectKey: mutedSnap.projectKey,
        memberDisplayName: "legacy-lib",
        mountKind: "dir",
        effectiveRole: "muted",
        enabled: true,
        snapshot: mutedSnap,
      },
    ];

    const built = buildEvolveDynamicInstructions({
      snapshot: wsSnap,
      projectName: "Container",
      environmentPath: "/work/task-1",
      branchName: null,
      budgetChars: 10_000,
      maxMemories: 12,
      federatedMembers,
    });

    assert.match(built.instructions, /topology=composite-workspace/u);
    assert.match(built.instructions, /\[acme-web \| P90\]/u);
    assert.match(built.instructions, /\[acme-api \| P95\]/u);
    assert.match(built.instructions, /跨仓联调协议/u);
    // Reference repo name is listed for on-demand lookup, but its rules are NOT auto-injected!
    assert.match(built.instructions, /Reference Member Repositories.*`acme-sdk`/u);
    assert.doesNotMatch(built.instructions, /REF_ONLY_SHOULD_NOT_AUTO_INJECT/u);
    // Muted repo is completely hidden
    assert.doesNotMatch(built.instructions, /MUTED_SHOULD_NOT_APPEAR/u);
    assert.doesNotMatch(built.instructions, /legacy-lib/u);

    // Budget enforcement check
    const tight = buildEvolveDynamicInstructions({
      snapshot: wsSnap,
      projectName: "Container",
      environmentPath: "/work/task-1",
      branchName: null,
      budgetChars: 1200,
      maxMemories: 12,
      federatedMembers,
    });
    assert.equal(tight.instructions.length <= 1200, true);
    assert.equal(built.memberInjectionSummary.length, 3);
  });

  it("persists workspace members while keeping role_override, avoids bbProjectId cache collision, and infers Closeout targets", () => {
    const db = new DatabaseSync(path.join(tempRoot, "members.db"));
    for (const stmt of EVOLVE_MIGRATIONS) db.exec(stmt);
    const store = createEvolveRepoStore(db as unknown as SqlDatabase);

    store.upsertProject({
      projectKey: "task-a-111111111111",
      displayName: "task-a",
      bbProjectId: "bb_container",
      identitySource: "directory",
      topology: "composite-workspace",
      normalizedRemote: null,
      commonDir: null,
      evolveRoot: path.join(tempRoot, "evolve-a"),
    });
    store.upsertProject({
      projectKey: "task-b-222222222222",
      displayName: "task-b",
      bbProjectId: "bb_container",
      identitySource: "directory",
      topology: "composite-workspace",
      normalizedRemote: null,
      commonDir: null,
      evolveRoot: path.join(tempRoot, "evolve-b"),
    });
    store.upsertWorktree({
      worktreeKey: "wt_task_a",
      projectKey: "task-a-111111111111",
      hostId: "local",
      environmentId: "env_a",
      path: "/containers/task-a",
      branch: null,
      isMainWorktree: false,
    });
    store.upsertWorktree({
      worktreeKey: "wt_task_b",
      projectKey: "task-b-222222222222",
      hostId: "local",
      environmentId: "env_b",
      path: "/containers/task-b",
      branch: null,
      isMainWorktree: false,
    });

    store.reconcileWorkspaceMembers("task-a-111111111111", [
      {
        memberProjectKey: "acme-web-111111111111",
        dirName: "acme-web",
        memberPath: "/containers/task-a/acme-web",
        memberWorktreeKey: "wt_child_web",
        mountKind: "dir",
        branch: "feat/a",
      },
      {
        memberProjectKey: "acme-sdk-333333333333",
        dirName: "acme-sdk",
        memberPath: "/containers/task-a/acme-sdk",
        memberWorktreeKey: "wt_child_sdk",
        mountKind: "symlink",
        branch: "main",
      },
    ]);
    assert.equal(
      store.setWorkspaceMemberRole("task-a-111111111111", "acme-sdk", "primary"),
      true,
    );

    // Subsequent reconcile preserves manual role_override!
    store.reconcileWorkspaceMembers("task-a-111111111111", [
      {
        memberProjectKey: "acme-web-111111111111",
        dirName: "acme-web",
        memberPath: "/containers/task-a/acme-web",
        memberWorktreeKey: "wt_child_web",
        mountKind: "dir",
        branch: "feat/a",
      },
      {
        memberProjectKey: "acme-sdk-333333333333",
        dirName: "acme-sdk",
        memberPath: "/containers/task-a/acme-sdk",
        memberWorktreeKey: "wt_child_sdk",
        mountKind: "symlink",
        branch: "v2",
      },
    ]);
    const membersAfter = store.listWorkspaceMembers("task-a-111111111111");
    assert.equal(membersAfter.length, 2);
    assert.equal(
      membersAfter.find((m) => m.dir_name === "acme-sdk")?.role_override,
      "primary",
    );

    // Verify ProjectSyncIndexCache never collides two container directories sharing bbProjectId!
    const cache = new ProjectSyncIndexCache();
    cache.primeFromStore(store);
    const lookupA = cache.lookupSync({
      bbProjectId: "bb_container",
      bbProjectName: "Container",
      environmentPath: "/containers/task-a",
    });
    const lookupB = cache.lookupSync({
      bbProjectId: "bb_container",
      bbProjectName: "Container",
      environmentPath: "/containers/task-b",
    });
    const lookupUnseenC = cache.lookupSync({
      bbProjectId: "bb_container",
      bbProjectName: "Container",
      environmentPath: "/containers/task-c-new",
    });
    assert.equal(lookupA.worktree?.projectKey, "task-a-111111111111");
    assert.equal(lookupB.worktree?.projectKey, "task-b-222222222222");
    assert.equal(lookupUnseenC.snapshot, null);

    // Candidate target inference test
    const dirMap = new Map([
      ["acme-web", "acme-web-111111111111"],
      ["acme-api", "acme-api-222222222222"],
    ]);
    assert.equal(
      inferSuggestedTargetProjectKey({
        title: "acme-web 表单防抖约定",
        content: "统一使用 hook 处理",
        memberDirToProjectKey: dirMap,
      }),
      "acme-web-111111111111",
    );
    assert.equal(
      inferSuggestedTargetProjectKey({
        title: "前后端联调规范",
        content: "acme-web 和 acme-api 都要校验字段",
        memberDirToProjectKey: dirMap,
      }),
      null,
    );
    assert.equal(
      inferSuggestedTargetProjectKey({
        title: "改动摘要",
        content: "更新接口校验",
        memberDirToProjectKey: dirMap,
        dirtyFilesByMember: new Map([["acme-api", 4]]),
      }),
      "acme-api-222222222222",
    );

    db.close();
  });

  it("tracks is_implicit_member upgrades, mirrors parent activation, and isolates Personal cache lookups", () => {
    const db = new DatabaseSync(path.join(tempRoot, "implicit.db"));
    for (const stmt of EVOLVE_MIGRATIONS) db.exec(stmt);
    const store = createEvolveRepoStore(db as unknown as SqlDatabase);

    store.upsertProject({
      projectKey: "personal-7443155bc78b",
      displayName: "Personal",
      bbProjectId: "proj_personal",
      identitySource: "bb-project",
      topology: "plain-directory",
      isImplicitMember: false,
      normalizedRemote: null,
      commonDir: null,
      evolveRoot: path.join(tempRoot, "evolve-personal"),
    });
    store.upsertProject({
      projectKey: "ws-multi-999999999999",
      displayName: "ws-multi",
      bbProjectId: "proj_ws",
      identitySource: "directory",
      topology: "composite-workspace",
      isImplicitMember: false,
      normalizedRemote: null,
      commonDir: null,
      evolveRoot: path.join(tempRoot, "evolve-ws"),
    });
    // Pre-migration style unlinked child repo should cleanly flip to implicit when synced under composite
    store.upsertProject({
      projectKey: "acme-sdk-444444444444",
      displayName: "acme-sdk",
      bbProjectId: null,
      identitySource: "git-remote",
      topology: "single-repo",
      isImplicitMember: true,
      normalizedRemote: "github.com/example/acme-sdk",
      commonDir: "/work/ws/acme-sdk/.git",
      evolveRoot: path.join(tempRoot, "evolve-sdk"),
    });
    store.upsertWorktree({
      worktreeKey: "wt_sdk",
      projectKey: "acme-sdk-444444444444",
      hostId: "local",
      environmentId: null,
      path: "/work/ws/acme-sdk",
      branch: "main",
      isMainWorktree: true,
    });
    store.reconcileWorkspaceMembers("ws-multi-999999999999", [
      {
        memberProjectKey: "acme-sdk-444444444444",
        dirName: "acme-sdk",
        memberPath: "/work/ws/acme-sdk",
        memberWorktreeKey: "wt_sdk",
        mountKind: "dir",
        branch: "main",
      },
    ]);

    const cache = new ProjectSyncIndexCache();
    cache.primeFromStore(store);

    const personalLookup = cache.lookupSync({
      bbProjectId: "proj_personal",
      bbProjectName: "Personal",
      bbProjectKind: "personal",
      workspaceProvisionType: "personal",
      environmentPath: "/work/personal/workspaces/thr_any_new",
    });
    assert.equal(personalLookup.snapshot ?? null, null);
    cache.refreshProject({
      projectKey: "personal-7443155bc78b",
      store,
      upstream: null,
    });
    const personalAfter = cache.lookupSync({
      bbProjectId: "proj_personal",
      bbProjectName: "Personal",
      bbProjectKind: "personal",
      workspaceProvisionType: "personal",
      environmentPath: "/work/personal/workspaces/thr_another_dir",
    });
    assert.equal(personalAfter.snapshot?.projectKey, "personal-7443155bc78b");

    // Implicit member follows parent composite workspace activation and stays hidden from top-level summary checks
    const summariesOff = cache.listProjectSummaries(store, {
      activationMode: "allowlist",
      enabledProjectKeys: [],
      disabledProjectKeys: [],
    });
    const wsOff = summariesOff.find((p) => p.projectKey === "ws-multi-999999999999");
    const sdkOff = summariesOff.find((p) => p.projectKey === "acme-sdk-444444444444");
    assert.equal(wsOff?.enabled, false);
    assert.equal(sdkOff?.isImplicitMember, true);
    assert.equal(wsOff?.members[0]?.isImplicitMember, true);
    assert.equal(wsOff?.members[0]?.enabled, false);

    const summariesParentOn = cache.listProjectSummaries(store, {
      activationMode: "allowlist",
      enabledProjectKeys: ["ws-multi-999999999999"],
      disabledProjectKeys: [],
    });
    const wsOn = summariesParentOn.find((p) => p.projectKey === "ws-multi-999999999999");
    assert.equal(wsOn?.enabled, true);
    assert.equal(wsOn?.members[0]?.enabled, true);

    // Registering the child repo as an explicit BB project promotes is_implicit_member 1 -> 0
    store.upsertProject({
      projectKey: "acme-sdk-444444444444",
      displayName: "acme-sdk",
      bbProjectId: "proj_real_sdk",
      identitySource: "git-remote",
      topology: "single-repo",
      isImplicitMember: false,
      normalizedRemote: "github.com/example/acme-sdk",
      commonDir: "/work/ws/acme-sdk/.git",
      evolveRoot: path.join(tempRoot, "evolve-sdk"),
    });
    // Subsequent composite reconcile passing isImplicitMember: true preserves 0 because bb_project_id is set
    store.upsertProject({
      projectKey: "acme-sdk-444444444444",
      displayName: "acme-sdk",
      bbProjectId: null,
      identitySource: "git-remote",
      topology: "single-repo",
      isImplicitMember: true,
      normalizedRemote: "github.com/example/acme-sdk",
      commonDir: "/work/ws/acme-sdk/.git",
      evolveRoot: path.join(tempRoot, "evolve-sdk"),
    });
    assert.equal(store.getProject("acme-sdk-444444444444")?.is_implicit_member, 0);

    // Pre-existing row with bbProjectId: null and isImplicitMember: false flips to 1 when synced as composite child
    store.upsertProject({
      projectKey: "legacy-child-555555555555",
      displayName: "legacy-child",
      bbProjectId: null,
      identitySource: "git-remote",
      topology: "single-repo",
      isImplicitMember: false,
      normalizedRemote: "github.com/example/legacy-child",
      commonDir: "/work/ws/legacy-child/.git",
      evolveRoot: path.join(tempRoot, "evolve-legacy-child"),
    });
    assert.equal(store.getProject("legacy-child-555555555555")?.is_implicit_member, 0);
    store.upsertProject({
      projectKey: "legacy-child-555555555555",
      displayName: "legacy-child",
      bbProjectId: null,
      identitySource: "git-remote",
      topology: "single-repo",
      isImplicitMember: true,
      normalizedRemote: "github.com/example/legacy-child",
      commonDir: "/work/ws/legacy-child/.git",
      evolveRoot: path.join(tempRoot, "evolve-legacy-child"),
    });
    assert.equal(store.getProject("legacy-child-555555555555")?.is_implicit_member, 1);

    // Reassigning stale thread captures and bindings preserves history on canonical Personal project
    store.upsertProject({
      projectKey: "thr-stale-666666666666",
      displayName: "thr_stale",
      bbProjectId: "proj_personal",
      identitySource: "directory",
      topology: "plain-directory",
      isImplicitMember: false,
      normalizedRemote: null,
      commonDir: null,
      evolveRoot: path.join(tempRoot, "evolve-stale"),
    });
    store.insertCapture({
      id: "cap_stale_1",
      projectKey: "thr-stale-666666666666",
      worktreeKey: "wt_stale",
      threadId: "thr_stale_1",
      threadTitle: "Test",
      trigger: "thread.idle",
      dirtyFilesCount: 0,
      summary: "Migrated capture summary",
      extractedWithModel: false,
      candidateCount: 0,
      createdAt: Date.now(),
    });
    store.upsertThreadBinding({
      threadId: "thr_stale_1",
      projectKey: "thr-stale-666666666666",
      worktreeKey: "wt_stale",
      worktreePath: "/work/personal/workspaces/thr_stale_1",
      branch: null,
      lastInjectedChars: 120,
    });
    store.reassignProjectBindingsAndCaptures(
      "thr-stale-666666666666",
      "personal-7443155bc78b",
    );
    store.deleteProject("thr-stale-666666666666");
    assert.equal(store.getProject("thr-stale-666666666666"), null);
    assert.equal(
      store.listCaptures({ projectKey: "personal-7443155bc78b", limit: 10 }).some(
        (c) => c.id === "cap_stale_1",
      ),
      true,
    );
    assert.equal(
      store.getThreadBinding("thr_stale_1")?.projectKey,
      "personal-7443155bc78b",
    );

    db.close();
  });
});
