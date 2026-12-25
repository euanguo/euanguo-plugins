import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

import { isEphemeralReviewSnapshotPath } from "../lib/domain/ephemeral-snapshot.ts";
import { isWithin, type WorkspaceFacts } from "../lib/domain/repo-identity.ts";
import { normalizeWorkspacePath } from "../lib/domain/workspace-key.ts";
import type { WorktreeSurvey } from "../lib/domain/worktree-removal.ts";
import type { WorkspaceProbe } from "../lib/stores/repo-facts.ts";
import { retryIdempotentSdkRead, type RetryOptions } from "./loopback-retry.ts";

export const WORKTREE_REMOVAL_TIMEOUT_MS = 120_000;

/**
 * The slice of the Git plugin's workspace status this server reads.
 *
 * The SDK's single-environment status read is retired. The Git plugin owns the same
 * read now, and its RPC validates the whole answer, so this schema admits only
 * the fields the worktree survey counts and leaves the rest alone.
 */
const gitWorkspaceStatusSchema = z.object({
  outcome: z.string(),
  workspace: z
    .looseObject({
      workingTree: z.object({
        files: z.array(z.object({ status: z.string() })),
      }),
      mergeBase: z
        .looseObject({
          aheadCount: z.number(),
          mergeBaseBranch: z.string().nullable(),
        })
        .nullable()
        .optional(),
    })
    .optional(),
});

const LIVE_THREAD_STATUSES: ReadonlySet<string> = new Set([
  "starting",
  "active",
  "stopping",
]);
const OPEN_TERMINAL_STATUSES: ReadonlySet<string> = new Set([
  "running",
  "starting",
  "disconnected",
]);

type GitRemovalResult =
  | { readonly status: "removed" }
  | { readonly status: "refused"; readonly reason: string }
  | { readonly status: "failed"; readonly message: string }
  | { readonly status: "fallback"; readonly reason: string };

export function createWorkspaceService(input: {
  readonly bb: BbPluginApi;
  readonly removeViaGit: (args: {
    path: string;
    hostId: string;
    mainRepoPath: string;
  }) => Promise<GitRemovalResult>;
  readonly probeWorkspaceFacts?: WorkspaceProbe;
  readonly signal?: AbortSignal;
  readonly retry?: Omit<RetryOptions, "callerSignal" | "disposeSignal">;
}) {
  const { bb, removeViaGit, probeWorkspaceFacts, signal, retry } = input;
  const readRetryOpts: RetryOptions = { ...retry, disposeSignal: signal };

  const readWorktreeStatus = async (
    environmentId: string,
    baseRef: string | null,
  ) => {
    const read = async (mergeBaseBranch: string | null) => {
      const status = await bb.sdk.plugins.callRpc({
        pluginId: "bb--git",
        method: "workspaceStatus",
        input: {
          environmentId,
          ...(mergeBaseBranch === null ? {} : { mergeBaseBranch }),
        },
        outputSchema: gitWorkspaceStatusSchema,
      });
      return status.outcome === "available" ? (status.workspace ?? null) : null;
    };
    if (baseRef === null) {
      try {
        return await read(null);
      } catch {
        return null;
      }
    }
    try {
      return await read(baseRef);
    } catch {
      try {
        return await read(null);
      } catch {
        return null;
      }
    }
  };

  const surveyWorktree = async (
    environmentId: string,
  ): Promise<WorktreeSurvey> => {
    const environment = await retryIdempotentSdkRead(
      () => bb.sdk.environments.get({ environmentId }),
      readRetryOpts,
    );
    const path = environment.path ?? "";
    const baseRef =
      environment.mergeBaseBranch ??
      environment.baseBranch ??
      (environment.defaultBranch === null
        ? null
        : `origin/${environment.defaultBranch}`);
    const status = await readWorktreeStatus(environmentId, baseRef);
    const listProjects = bb.sdk.projects.list;
    const [threads, terminals, project, allProjects] = await Promise.all([
      retryIdempotentSdkRead(
        () =>
          bb.sdk.threads.list({
            environmentId,
            archived: false,
            includeHidden: true,
            limit: 200,
          }),
        readRetryOpts,
      ),
      retryIdempotentSdkRead(
        () =>
          bb.sdk.terminals.list({
            scope: { kind: "environment", environmentId },
          }),
        readRetryOpts,
      ),
      retryIdempotentSdkRead(
        () => bb.sdk.projects.get({ projectId: environment.projectId }),
        readRetryOpts,
      ),
      typeof listProjects === "function"
        ? retryIdempotentSdkRead(() => listProjects({}), readRetryOpts).catch(
            () => null,
          )
        : Promise.resolve(null),
    ]);
    const source =
      project.sources.find((candidate) => candidate.isDefault) ??
      project.sources[0];
    const existence =
      path.length === 0
        ? {}
        : (
            await retryIdempotentSdkRead(
              () =>
                bb.sdk.hosts.pathsExist({
                  hostId: environment.hostId,
                  paths: [path],
                }),
              readRetryOpts,
            )
          ).existence;
    const files = status?.workingTree.files ?? [];
    const directoryExists = path.length > 0 && existence[path] === true;
    const alias = environment.name?.trim() ?? "";
    const normalizedPath = normalizeWorkspacePath(path);

    const sameHostSourcePaths: string[] = [];
    const seenRawSources = new Set<string>();
    for (const candidateProject of [project, ...(allProjects ?? [])]) {
      for (const candidate of candidateProject.sources) {
        const candidateHostId = (candidate as { readonly hostId?: string | null }).hostId;
        if (
          candidateHostId !== undefined &&
          candidateHostId !== null &&
          candidateHostId !== environment.hostId
        ) {
          continue;
        }
        const normalizedSource = normalizeWorkspacePath(candidate.path);
        if (normalizedSource === null || seenRawSources.has(candidate.path)) continue;
        seenRawSources.add(candidate.path);
        sameHostSourcePaths.push(candidate.path);
      }
    }

    const factsByPath = new Map<string, WorkspaceFacts>();
    if (probeWorkspaceFacts !== undefined && path.length > 0) {
      const probePaths = [...new Set([path, ...sameHostSourcePaths])];
      try {
        const probed = await probeWorkspaceFacts(environment.hostId, probePaths);
        for (const fact of probed) {
          const normalizedFactPath = normalizeWorkspacePath(fact.path);
          if (normalizedFactPath !== null) factsByPath.set(normalizedFactPath, fact);
        }
      } catch {
        // Leave factsByPath empty so snapshot verification fails closed below.
      }
    }

    const targetFact =
      normalizedPath === null ? undefined : factsByPath.get(normalizedPath);
    const targetCandidates = new Set<string>();
    if (normalizedPath !== null) targetCandidates.add(normalizedPath);
    const targetRealPath = normalizeWorkspacePath(targetFact?.realPath);
    if (targetRealPath !== null) targetCandidates.add(targetRealPath);

    const sourceCandidates = new Set<string>();
    for (const rawSourcePath of sameHostSourcePaths) {
      const normalizedSource = normalizeWorkspacePath(rawSourcePath);
      if (normalizedSource === null) continue;
      sourceCandidates.add(normalizedSource);
      const sourceRealPath = normalizeWorkspacePath(
        factsByPath.get(normalizedSource)?.realPath,
      );
      if (sourceRealPath !== null) sourceCandidates.add(sourceRealPath);
    }

    const matchesProjectSource =
      targetCandidates.size > 0 &&
      [...targetCandidates].some((candidate) =>
        [...sourceCandidates].some(
          (sourcePath) =>
            candidate === sourcePath || isWithin(sourcePath, candidate),
        ),
      );
    const isProjectSource =
      matchesProjectSource || targetFact?.isMainWorktree === true;

    const snapshotDeleteUnsafe =
      !environment.isWorktree &&
      isEphemeralReviewSnapshotPath(path) &&
      (environment.isGitRepo === true ||
        (targetFact !== undefined &&
          (targetFact.isMainWorktree ||
            targetFact.isLinkedWorktree ||
            targetFact.isNestedRepository ||
            targetFact.commonDir !== null)) ||
        (directoryExists &&
          targetFact !== undefined &&
          (targetFact.realPath === null ||
            !isEphemeralReviewSnapshotPath(targetFact.realPath))) ||
        (directoryExists &&
          probeWorkspaceFacts !== undefined &&
          targetFact === undefined));

    return {
      path,
      hostId: environment.hostId,
      branch: environment.branchName,
      ...(alias.length === 0 ? {} : { alias }),
      bbOwned: environment.managed,
      gitWorktree: environment.isWorktree,
      directoryExists,
      mainRepoPath: source?.path ?? null,
      ...(isProjectSource ? { isProjectSource: true } : {}),
      ...(snapshotDeleteUnsafe ? { snapshotDeleteUnsafe: true } : {}),
      changedFiles: files.filter((file) => file.status !== "??").length,
      untrackedFiles: files.filter((file) => file.status === "??").length,
      aheadCommits: status?.mergeBase?.aheadCount ?? 0,
      baseRef: status?.mergeBase?.mergeBaseBranch ?? null,
      ...(environment.isWorktree && directoryExists && status === null
        ? { statusUnavailable: true }
        : {}),
      threads: threads.length,
      liveThreads: threads.filter((thread) =>
        LIVE_THREAD_STATUSES.has(thread.status),
      ).length,
      openTerminals: terminals.sessions.filter((session) =>
        OPEN_TERMINAL_STATUSES.has(session.status),
      ).length,
    };
  };

  const removeWorktreeDirectory = async (args: {
    path: string;
    hostId: string;
    mainRepoPath: string | null;
  }): Promise<{ directory: "removed" | "failed"; message: string | null }> => {
    let note: string | null = null;
    try {
      if (args.mainRepoPath !== null) {
        const attempt = await removeViaGit({
          path: args.path,
          hostId: args.hostId,
          mainRepoPath: args.mainRepoPath,
        });
        if (attempt.status === "removed") {
          return { directory: "removed", message: null };
        }
        if (attempt.status === "failed") {
          return { directory: "failed", message: attempt.message };
        }
        if (attempt.status === "refused") {
          return { directory: "failed", message: attempt.reason };
        }
        note = attempt.reason;
      }
      await bb.sdk.files.remove({
        hostId: args.hostId,
        path: args.path,
        recursive: true,
      });
      return { directory: "removed", message: note };
    } catch (error) {
      return {
        directory: "failed",
        message: error instanceof Error ? error.message : String(error),
      };
    }
  };

  const projectSource = async (
    projectId: string,
  ): Promise<{ path: string; hostId: string } | null> => {
    const project = await retryIdempotentSdkRead(
      () => bb.sdk.projects.get({ projectId }),
      readRetryOpts,
    );
    const source =
      project.sources.find((candidate) => candidate.isDefault) ??
      project.sources[0];
    const path = source?.path ?? null;
    const hostId = source?.hostId ?? null;
    if (path === null || hostId === null) return null;
    return { path, hostId };
  };

  return { surveyWorktree, removeWorktreeDirectory, projectSource };
}
