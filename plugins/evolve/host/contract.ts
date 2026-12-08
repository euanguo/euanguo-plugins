import { z } from "zod";
import {
  codeNeighborSchema,
  codeSymbolHitSchema,
  codegraphOverviewSchema,
} from "../lib/schemas/evolve.ts";
import { defineRpcContract } from "../lib/schemas/rpc-contract.ts";

export const hostWorktreeFactSchema = z.object({
  path: z.string(),
  branch: z.string().nullable(),
  head: z.string().nullable(),
  detached: z.boolean(),
  prunable: z.boolean(),
});

export const hostChildRepoFactSchema = z.object({
  dirName: z.string(),
  path: z.string(),
  realPath: z.string(),
  mountKind: z.enum(["dir", "symlink"]),
  repositoryRoot: z.string(),
  commonDir: z.string(),
  remoteUrl: z.string().nullable(),
  branch: z.string().nullable(),
  isMainWorktree: z.boolean(),
  isLinkedWorktree: z.boolean(),
});

export const hostWorkspaceFactSchema = z.object({
  path: z.string(),
  realPath: z.string().nullable(),
  isDirectory: z.boolean(),
  isMainWorktree: z.boolean(),
  isLinkedWorktree: z.boolean(),
  isNestedRepository: z.boolean(),
  repositoryRoot: z.string().nullable(),
  commonDir: z.string().nullable(),
  remoteUrl: z.string().nullable(),
  worktrees: z.array(hostWorktreeFactSchema).readonly(),
  childRepos: z.array(hostChildRepoFactSchema).readonly().default([]),
  childReposTruncated: z.boolean().default(false),
});

export const evolveHostSignals = {
  codegraphProgress: {
    payload: z.object({
      projectKey: z.string(),
      worktreeKey: z.string(),
      phase: z.string(),
      current: z.number(),
      total: z.number(),
    }),
  },
} as const;

export const evolveHostContract = defineRpcContract({
  resolveWorkspaceFacts: {
    input: z.object({
      paths: z.array(z.string()).max(200),
    }),
    output: z.object({
      facts: z.array(hostWorkspaceFactSchema).readonly(),
    }),
    experimental_retryable: true,
  },
  probeRuntime: {
    input: z.object({
      pluginRootHint: z.string().optional(),
    }),
    output: z.object({
      ok: z.boolean(),
      dataDir: z.string(),
      codegraphAvailable: z.boolean(),
      codegraphError: z.string().nullable(),
    }),
    experimental_retryable: true,
  },
  setupCodegraphRuntime: {
    input: z.object({
      pluginRootHint: z.string().optional(),
      upstreamVersion: z.string().optional(),
    }),
    output: z.object({
      ok: z.boolean(),
      runtimeDir: z.string(),
      codegraphAvailable: z.boolean(),
      error: z.string().nullable(),
    }),
  },
  getWorktreeActivity: {
    input: z.object({
      worktreePath: z.string(),
    }),
    output: z.object({
      isGit: z.boolean(),
      branch: z.string().nullable(),
      headSha: z.string().nullable(),
      dirtyFiles: z.array(z.string()),
      dirtyCount: z.number().int().nonnegative(),
    }),
    experimental_retryable: true,
  },
  codegraphStatus: {
    input: z.object({
      projectKey: z.string(),
      worktreeKey: z.string(),
      pluginRootHint: z.string().optional(),
    }),
    output: z.object({
      codegraphAvailable: z.boolean(),
      codegraphError: z.string().nullable(),
      status: z.enum(["unindexed", "indexing", "ready", "error", "unavailable"]),
      sandboxRoot: z.string(),
      nodeCount: z.number().int().nonnegative(),
      edgeCount: z.number().int().nonnegative(),
      fileCount: z.number().int().nonnegative(),
      updatedAt: z.number().nullable(),
      error: z.string().nullable(),
    }),
    experimental_retryable: true,
  },
  codegraphIndex: {
    input: z.object({
      projectKey: z.string(),
      worktreeKey: z.string(),
      worktreePath: z.string(),
      mode: z.enum(["sync", "rebuild"]).default("sync"),
      pluginRootHint: z.string().optional(),
    }),
    output: z.object({
      ok: z.boolean(),
      sandboxRoot: z.string(),
      filesSynced: z.number().int().nonnegative(),
      nodeCount: z.number().int().nonnegative(),
      edgeCount: z.number().int().nonnegative(),
      fileCount: z.number().int().nonnegative(),
      updatedAt: z.number(),
      error: z.string().nullable(),
    }),
  },
  codegraphSearch: {
    input: z.object({
      projectKey: z.string(),
      worktreeKey: z.string(),
      query: z.string(),
      limit: z.number().int().min(1).max(50).optional(),
      paths: z.array(z.string()).optional(),
      pluginRootHint: z.string().optional(),
    }),
    output: z.object({
      hits: z.array(codeSymbolHitSchema),
    }),
    experimental_retryable: true,
  },
  codegraphNeighbors: {
    input: z.object({
      projectKey: z.string(),
      worktreeKey: z.string(),
      symbolId: z.string(),
      direction: z.enum(["callers", "callees"]),
      depth: z.number().int().min(1).max(3).optional(),
      pluginRootHint: z.string().optional(),
    }),
    output: z.object({
      symbol: codeSymbolHitSchema.extend({
        content: z.string(),
      }),
      neighbors: z.array(codeNeighborSchema),
    }),
    experimental_retryable: true,
  },
  codegraphOverview: {
    input: z.object({
      projectKey: z.string(),
      worktreeKey: z.string(),
      hubLimit: z.number().int().min(1).max(30).optional(),
      fileLimit: z.number().int().min(1).max(40).optional(),
      edgeLimit: z.number().int().min(1).max(50).optional(),
      pluginRootHint: z.string().optional(),
    }),
    output: codegraphOverviewSchema,
    experimental_retryable: true,
  },
  codegraphClean: {
    input: z.object({
      projectKey: z.string(),
      worktreeKey: z.string().nullable(),
    }),
    output: z.object({
      removedCount: z.number().int().nonnegative(),
    }),
  },
});
