import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { NewThreadRequest } from "@get-bb/plugin-sdk/app";

import {
  buildSpawnRequestPayload,
  resolveWorkspaceSpawnSeed,
} from "../hooks/use-new-thread.ts";

function sampleRequest(
  overrides: Partial<NewThreadRequest> = {},
): NewThreadRequest {
  return {
    projectId: "proj_default",
    providerId: "codex",
    model: "gpt-5",
    reasoningLevel: "medium",
    permissionMode: "accept-edits",
    executionInputSources: {
      providerId: "explicit",
      model: "explicit",
      reasoningLevel: "explicit",
      permissionMode: "explicit",
    },
    environment: { type: "project-default" },
    input: [{ type: "text", text: "Hello", mentions: [] }],
    ...overrides,
  };
}

describe("buildSpawnRequestPayload", () => {
  it("re-asserts reuse environment so empty/unindexed worktrees do not fall back", () => {
    const request = sampleRequest({
      projectId: "proj_personal",
      environment: { type: "project-default" },
    });
    const payload = buildSpawnRequestPayload({
      request,
      environment: { type: "reuse", environmentId: "env_empty_wt" },
      fallbackProjectId: "proj_repo",
    });
    assert.deepEqual(payload.environment, {
      type: "reuse",
      environmentId: "env_empty_wt",
    });
    assert.equal(payload.projectId, "proj_repo");
  });

  it("locks projectId and environment for locked feature root seeds", () => {
    const request = sampleRequest({
      projectId: "proj_other",
      environment: { type: "project-default" },
    });
    const payload = buildSpawnRequestPayload({
      request,
      projectId: "proj_features",
      environment: {
        type: "host",
        hostId: "host_1",
        workspace: { type: "unmanaged", path: "/work/harbor-features/feat-x" },
      },
      locked: true,
    });
    assert.equal(payload.projectId, "proj_features");
    assert.deepEqual(payload.environment, {
      type: "host",
      hostId: "host_1",
      workspace: { type: "unmanaged", path: "/work/harbor-features/feat-x" },
    });
  });

  it("preserves user environment choices for non-reuse, unlocked seeds", () => {
    const request = sampleRequest({
      projectId: "proj_repo",
      environment: {
        type: "host",
        hostId: "host_1",
        workspace: {
          type: "managed-worktree",
          baseBranch: { kind: "named", name: "main" },
        },
      },
    });
    const payload = buildSpawnRequestPayload({
      request,
      projectId: "proj_repo",
      environment: {
        type: "host",
        hostId: "host_1",
        workspace: {
          type: "managed-worktree",
          baseBranch: { kind: "default" },
        },
      },
    });
    assert.deepEqual(payload.environment, request.environment);
    assert.equal(payload.projectId, "proj_repo");
  });

  it("preserves explicit user project switches instead of forcing the seeded reuse environment", () => {
    const request = sampleRequest({
      projectId: "proj_other",
      environment: { type: "project-default" },
    });
    const payload = buildSpawnRequestPayload({
      request,
      projectId: "proj_repo",
      environment: { type: "reuse", environmentId: "env_repo_main" },
    });
    assert.equal(payload.projectId, "proj_other");
    assert.deepEqual(payload.environment, { type: "project-default" });
  });

  it("preserves explicit user environment switches away from a seeded reuse environment", () => {
    const request = sampleRequest({
      projectId: "proj_repo",
      environment: {
        type: "host",
        hostId: "host_1",
        workspace: {
          type: "managed-worktree",
          baseBranch: { kind: "default" },
        },
      },
    });
    const payload = buildSpawnRequestPayload({
      request,
      projectId: "proj_repo",
      environment: { type: "reuse", environmentId: "env_repo_main" },
    });
    assert.deepEqual(payload.environment, request.environment);
  });

  it("re-asserts host/unmanaged conflict seeds when composer falls back to project-default", () => {
    const seed = {
      type: "host" as const,
      hostId: "host_1",
      workspace: { type: "unmanaged" as const, path: "/work/sample-portal" },
    };
    const request = sampleRequest({
      projectId: "proj_portal",
      environment: { type: "project-default" },
    });
    const payload = buildSpawnRequestPayload({
      request,
      projectId: "proj_portal",
      environment: seed,
    });
    assert.deepEqual(payload.environment, seed);
  });
});

describe("resolveWorkspaceSpawnSeed", () => {
  it("seeds host/unmanaged for a re-homed non-managed workspace with no record under the owning project", () => {
    const seed = resolveWorkspaceSpawnSeed({
      projectId: "proj_portal",
      workspace: {
        kind: "project-checkout",
        hostId: "host_remote",
        path: "/work/sample-portal",
        managed: false,
        canonicalEnvironmentId: "env_personal",
        environmentId: "env_personal",
        records: [
          {
            environmentId: "env_personal",
            claimedProjectId: "proj_personal",
            providerId: "project-checkout",
            name: null,
            branchName: "main",
            isWorktree: false,
          },
        ],
      },
    });
    assert.deepEqual(seed, {
      type: "host",
      hostId: "host_remote",
      workspace: { type: "unmanaged", path: "/work/sample-portal" },
    });
  });

  it("prefers the same-project environment record when multiple records exist", () => {
    const seed = resolveWorkspaceSpawnSeed({
      projectId: "proj_portal",
      fallbackEnvironmentId: "env_personal",
      workspace: {
        kind: "project-checkout",
        hostId: "host_remote",
        path: "/work/sample-portal",
        managed: false,
        canonicalEnvironmentId: "env_portal",
        environmentId: "env_portal",
        records: [
          {
            environmentId: "env_personal",
            claimedProjectId: "proj_personal",
            providerId: "project-checkout",
            name: null,
            branchName: "main",
            isWorktree: false,
          },
          {
            environmentId: "env_portal",
            claimedProjectId: "proj_portal",
            providerId: "project-checkout",
            name: null,
            branchName: "main",
            isWorktree: false,
          },
        ],
      },
    });
    assert.deepEqual(seed, {
      type: "reuse",
      environmentId: "env_portal",
    });
  });

  it("keeps reuse for a foreign managed worktree so server validation surfaces a clear error", () => {
    const seed = resolveWorkspaceSpawnSeed({
      projectId: "proj_portal",
      workspace: {
        kind: "git-worktree",
        hostId: "host_local",
        path: "/work/wt/managed-1",
        managed: true,
        canonicalEnvironmentId: "env_managed_other",
        environmentId: "env_managed_other",
        records: [
          {
            environmentId: "env_managed_other",
            claimedProjectId: "proj_other",
            providerId: "git-worktree",
            name: null,
            branchName: "feat/x",
            isWorktree: true,
            managed: true,
          },
        ],
      },
    });
    assert.deepEqual(seed, {
      type: "reuse",
      environmentId: "env_managed_other",
    });
  });
});
