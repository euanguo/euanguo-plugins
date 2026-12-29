/**
 * Single source of truth for resolving a thread spawn's target environment
 * before handing it to `bb.sdk.threads.spawn`.
 *
 * Harbor's sidebar can virtually re-home a physical directory under the project
 * whose source owns it (`workspaceOwnership === "filesystem"`), even when bb
 * only holds an older environment record filed under another project (such as
 * Personal). Submitting `{ type: "reuse", environmentId }` with a different
 * `projectId` causes bb core to fail with `409 Environment belongs to a
 * different project`.
 *
 * This resolver eliminates that class of failures across UI RPCs, orphan
 * activation, and agent tools by:
 * 1. Respecting the user's `workspaceOwnership` preference (`filesystem` vs `claimed`).
 * 2. Checking live bb environment records when the sidebar index is cold,
 *    truncated (>500 environments), or missing a destroyed record.
 * 3. Swapping cross-project `reuse` targets to an active environment already
 *    filed under `projectId` at the same physical path (including symlink
 *    aliases), or falling back to `{ type: "host", hostId, workspace: { type: "unmanaged", path } }`
 *    so bb creates the owning project's own environment record automatically.
 * 4. Failing fast with actionable errors for BB-managed worktrees owned by
 *    another project, personal-workspace cross-project mismatches, dangling
 *    directories removed from disk, and unrecoverable destroyed environments.
 */

import type { BbPluginApi } from "@get-bb/plugin-sdk";

import type { SidebarIndex } from "../lib/agent/index-cache.ts";
import type { AppearanceValues } from "../lib/domain/appearance.ts";
import { isEnvironmentUnusableForSpawn } from "../lib/domain/workspace.ts";
import { normalizeWorkspacePath } from "../lib/domain/workspace-key.ts";
import {
  environmentFiledUnder,
  type WorkspaceOwnership,
  type WorkspaceOwnershipMap,
} from "../lib/domain/workspace-ownership.ts";
import { retryIdempotentSdkRead, type RetryOptions } from "./loopback-retry.ts";

export type WorkspaceOwnershipMode = AppearanceValues["workspaceOwnership"];

export type SpawnEnvironmentArg = NonNullable<
  Parameters<BbPluginApi["sdk"]["threads"]["spawn"]>[0]["environment"]
>;

type ReuseEnvironment = {
  readonly type: "reuse";
  readonly environmentId: string;
};

type HostUnmanagedEnvironment = {
  readonly type: "host";
  readonly hostId?: string;
  readonly workspace: {
    readonly type: "unmanaged";
    readonly path: string | null;
    readonly branch?: unknown;
  };
};

interface EnvironmentSnapshot {
  readonly id: string;
  readonly projectId: string;
  readonly hostId: string | null;
  readonly path: string | null;
  readonly providerId: string | null;
  readonly workspaceProvisionType: string | null;
  readonly managed: boolean;
  readonly isManagedWorktree: boolean;
  readonly dangling: boolean;
  readonly unusable: boolean;
  readonly status: string | null;
  readonly statusMessage: string | null;
  readonly lifecyclePhase: string | null;
  readonly hostLifecycle: string | null;
}

export interface ResolveSpawnEnvironmentInput {
  readonly bb: BbPluginApi;
  readonly projectId: string;
  readonly environment: SpawnEnvironmentArg | undefined;
  readonly index: SidebarIndex | null;
  /**
   * When `"filesystem"`, reject reusing a workspace whose unambiguous physical
   * owner differs from `projectId`. Pass `"claimed"` when the user chose BB
   * claims or when an agent explicitly targets a raw environment id.
   */
  readonly ownershipMode: WorkspaceOwnershipMode;
  /**
   * Optional cache-bypassing directory check invoked only when the sidebar
   * index marks a target workspace `dangling`, preventing 30s probe-cache
   * false positives after a user recreates a directory on disk.
   */
  readonly verifyPathExists?: (
    hostId: string,
    path: string,
  ) => Promise<boolean | null>;
  readonly retry?: RetryOptions;
}

export interface ResolvedSpawnEnvironment {
  readonly environment: SpawnEnvironmentArg | undefined;
  /** True when the resolver rewrote a reuse target into a host/unmanaged or personal launch that may create a new bb environment record. */
  readonly mayCreateEnvironment: boolean;
}

const PERSONAL_WORKSPACE_PROVIDER = "personal-workspace";
const HARBOR_MULTI_REPO_PROVIDER = "harbor-multi-repo";

export function isReuseEnvironment(value: unknown): value is ReuseEnvironment {
  if (typeof value !== "object" || value === null) return false;
  return (
    (value as { type?: unknown }).type === "reuse" &&
    typeof (value as { environmentId?: unknown }).environmentId === "string"
  );
}

function isHostUnmanagedEnvironment(
  value: unknown,
): value is HostUnmanagedEnvironment {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as {
    type?: unknown;
    workspace?: { type?: unknown; path?: unknown } | null;
  };
  return (
    candidate.type === "host" &&
    typeof candidate.workspace === "object" &&
    candidate.workspace !== null &&
    candidate.workspace.type === "unmanaged"
  );
}

function projectLabel(
  index: SidebarIndex | null,
  projectId: string,
): string {
  const name = index?.projects.find((item) => item.id === projectId)?.name?.trim();
  return name && name.length > 0 ? `"${name}" (${projectId})` : projectId;
}

function isPersonalEnvironmentRecord(record: {
  readonly providerId?: string | null;
  readonly environmentProviderId?: string | null;
  readonly workspaceProvisionType?: string | null;
}): boolean {
  return (
    record.providerId === PERSONAL_WORKSPACE_PROVIDER ||
    record.environmentProviderId === PERSONAL_WORKSPACE_PROVIDER ||
    record.workspaceProvisionType === "personal"
  );
}

function isManagedWorktreeRecord(record: {
  readonly managed?: boolean | null;
  readonly isWorktree?: boolean | null;
  readonly workspaceProvisionType?: string | null;
  readonly workspaceDisplayKind?: string | null;
}): boolean {
  return (
    record.workspaceProvisionType === "managed-worktree" ||
    record.workspaceDisplayKind === "managed-worktree" ||
    (record.managed === true && record.isWorktree === true)
  );
}

function isNonConvertibleManagedRecord(record: {
  readonly managed?: boolean | null;
  readonly isWorktree?: boolean | null;
  readonly providerId?: string | null;
  readonly environmentProviderId?: string | null;
  readonly workspaceProvisionType?: string | null;
  readonly workspaceDisplayKind?: string | null;
}): boolean {
  if (isManagedWorktreeRecord(record)) return true;
  const providerId = record.providerId ?? record.environmentProviderId ?? null;
  // Harbor's multi-repo provider declares `ownsPath: false` on a regular feature folder.
  if (providerId === HARBOR_MULTI_REPO_PROVIDER) return false;
  return record.managed === true;
}

function pathSpellingsForEnvironment(
  index: SidebarIndex | null,
  environmentId: string,
  rawPath: string | null,
): Set<string> {
  const spellings = new Set<string>();
  const normalizedRaw = normalizeWorkspacePath(rawPath);
  if (normalizedRaw !== null) spellings.add(normalizedRaw);
  if (index === null) return spellings;
  for (const repo of index.repoFacts.repos) {
    for (const workspace of repo.workspaces) {
      if (!workspace.environmentIds.includes(environmentId)) continue;
      const canonical = normalizeWorkspacePath(workspace.path);
      if (canonical !== null) spellings.add(canonical);
      for (const raw of workspace.rawPaths) {
        const normalized = normalizeWorkspacePath(raw);
        if (normalized !== null) spellings.add(normalized);
      }
    }
  }
  return spellings;
}

function activeReplacementFromIndex(
  index: SidebarIndex | null,
  ownership: WorkspaceOwnershipMap,
  row: WorkspaceOwnership | undefined,
  projectId: string,
): string | null {
  const candidateId = environmentFiledUnder(
    ownership,
    row?.workspaceKey ?? null,
    projectId,
  );
  if (candidateId === null) return null;
  const descriptor = index?.environments[candidateId];
  if (descriptor?.dangling === true || descriptor?.unusableForSpawn === true) {
    return null;
  }
  return candidateId;
}

async function readLiveEnvironment(
  bb: BbPluginApi,
  environmentId: string,
  retry: RetryOptions | undefined,
): Promise<EnvironmentSnapshot | null> {
  if (!bb.sdk.environments?.get) return null;
  const env = await retryIdempotentSdkRead(
    () => bb.sdk.environments.get({ environmentId }),
    retry ?? {},
  ).catch(() => null);
  if (env === null || env === undefined) return null;
  return {
    id: env.id,
    projectId: env.projectId,
    hostId: typeof env.hostId === "string" ? env.hostId : null,
    path: typeof env.path === "string" ? env.path : null,
    providerId:
      typeof env.environmentProviderId === "string"
        ? env.environmentProviderId
        : null,
    workspaceProvisionType:
      typeof env.workspaceProvisionType === "string"
        ? env.workspaceProvisionType
        : null,
    managed: isNonConvertibleManagedRecord(env),
    isManagedWorktree: isManagedWorktreeRecord(env),
    dangling: false,
    unusable: isEnvironmentUnusableForSpawn(env),
    status: typeof env.status === "string" ? env.status : null,
    statusMessage:
      typeof env.statusMessage === "string" && env.statusMessage.trim().length > 0
        ? env.statusMessage.trim()
        : null,
    lifecyclePhase:
      typeof env.lifecycle?.phase === "string" ? env.lifecycle.phase : null,
    hostLifecycle:
      typeof env.hostLifecycle === "string" ? env.hostLifecycle : null,
  };
}

async function findLiveEnvironmentForProject(input: {
  readonly bb: BbPluginApi;
  readonly hostId: string;
  readonly projectId: string;
  readonly pathSpellings: ReadonlySet<string>;
  readonly excludeEnvironmentId?: string;
  readonly retry?: RetryOptions;
}): Promise<string | null> {
  if (input.pathSpellings.size === 0) return null;
  const list = await retryIdempotentSdkRead(
    () => input.bb.sdk.environments.list({ hostId: input.hostId, limit: 1_000 }),
    input.retry ?? {},
  ).catch(() => []);
  const matches = list.filter((candidate) => {
    if (candidate.id === input.excludeEnvironmentId) return false;
    if (candidate.projectId !== input.projectId) return false;
    if (isPersonalEnvironmentRecord(candidate)) {
      return false;
    }
    if (isEnvironmentUnusableForSpawn(candidate)) return false;
    const normalized = normalizeWorkspacePath(candidate.path);
    return normalized !== null && input.pathSpellings.has(normalized);
  });
  matches.sort(
    (left, right) =>
      Number(left.environmentProviderId !== "project-checkout") -
        Number(right.environmentProviderId !== "project-checkout") ||
      left.id.localeCompare(right.id),
  );
  return matches[0]?.id ?? null;
}

function findForeignManagedWorktreeAtPath(input: {
  readonly index: SidebarIndex | null;
  readonly hostId: string | undefined;
  readonly path: string | null;
  readonly projectId: string;
}): {
  readonly environmentId: string;
  readonly claimedProjectId: string;
  readonly isManagedWorktree: boolean;
} | null {
  const { index, hostId, path, projectId } = input;
  if (index === null || hostId === undefined) return null;
  const normalized = normalizeWorkspacePath(path);
  if (normalized === null) return null;
  for (const descriptor of Object.values(index.environments)) {
    if (descriptor.hostId !== hostId) continue;
    if (descriptor.projectId === projectId) continue;
    if (descriptor.unusableForSpawn === true) continue;
    if (isPersonalEnvironmentRecord(descriptor)) continue;
    if (!isNonConvertibleManagedRecord(descriptor)) continue;
    const candidatePath = normalizeWorkspacePath(descriptor.path);
    if (candidatePath === normalized) {
      return {
        environmentId: descriptor.id,
        claimedProjectId: descriptor.projectId,
        isManagedWorktree: isManagedWorktreeRecord(descriptor),
      };
    }
  }
  return null;
}

function managedEnvironmentConflictError(
  index: SidebarIndex | null,
  projectId: string,
  claimedProjectId: string,
  isManagedWorktree: boolean,
): Error {
  const noun = isManagedWorktree ? "BB-managed worktree" : "managed environment";
  return new Error(
    `Cannot start a ${projectLabel(index, projectId)} thread inside a ${noun} owned by ${projectLabel(index, claimedProjectId)}. ` +
      (isManagedWorktree
        ? "Create a new worktree for this project, or start the thread under the owning worktree's project."
        : "Start the thread under the owning project, or choose another workspace."),
  );
}

function unusableManagedEnvironmentError(snapshot: EnvironmentSnapshot): Error {
  const noun = snapshot.isManagedWorktree
    ? "managed worktree environment"
    : "managed environment";
  if (snapshot.status === "error") {
    const detail =
      snapshot.statusMessage === null ? "" : ` (${snapshot.statusMessage})`;
    return new Error(
      `This ${noun} is in an error state${detail}. Create a new workspace or choose another one.`,
    );
  }
  if (
    snapshot.lifecyclePhase === "teardown" ||
    snapshot.hostLifecycle === "removing" ||
    snapshot.hostLifecycle === "cleanup-failed"
  ) {
    return new Error(
      `This ${noun} is being removed or failed cleanup. Create a new worktree or choose another workspace.`,
    );
  }
  return new Error(
    `This ${noun} was removed. Create a new worktree or choose another workspace.`,
  );
}

function buildUnmanagedFallback(
  hostId: string,
  path: string,
): SpawnEnvironmentArg {
  return {
    type: "host",
    hostId,
    workspace: { type: "unmanaged", path },
  };
}

export async function resolveSpawnEnvironment(
  input: ResolveSpawnEnvironmentInput,
): Promise<ResolvedSpawnEnvironment> {
  const {
    bb,
    projectId,
    environment,
    index,
    ownershipMode,
    verifyPathExists,
    retry,
  } = input;

  if (environment === undefined) {
    return { environment: undefined, mayCreateEnvironment: false };
  }

  // Guard direct host/unmanaged requests against targeting a foreign managed environment.
  if (isHostUnmanagedEnvironment(environment)) {
    const foreignManaged = findForeignManagedWorktreeAtPath({
      index,
      hostId: environment.hostId,
      path: environment.workspace.path,
      projectId,
    });
    if (foreignManaged !== null) {
      throw managedEnvironmentConflictError(
        index,
        projectId,
        foreignManaged.claimedProjectId,
        foreignManaged.isManagedWorktree,
      );
    }
    return { environment, mayCreateEnvironment: true };
  }

  if (!isReuseEnvironment(environment)) {
    return { environment, mayCreateEnvironment: false };
  }

  const ownership = index?.repoFacts.workspaceOwnership ?? {};
  const row = ownership[environment.environmentId];
  const indexedDescriptor = index?.environments[environment.environmentId];

  // When the environment is absent from the index (cold start, >500 truncation,
  // or already destroyed) or flagged unusable (`error`/`removing`/`teardown`),
  // inspect the live bb record for up-to-date status and path.
  let snapshot: EnvironmentSnapshot | null =
    indexedDescriptor === undefined || indexedDescriptor.unusableForSpawn === true
      ? await readLiveEnvironment(bb, environment.environmentId, retry)
      : {
          id: indexedDescriptor.id,
          projectId: indexedDescriptor.projectId,
          hostId: indexedDescriptor.hostId,
          path: indexedDescriptor.path,
          providerId: indexedDescriptor.providerId,
          workspaceProvisionType: indexedDescriptor.workspaceProvisionType ?? null,
          managed: isNonConvertibleManagedRecord(indexedDescriptor),
          isManagedWorktree: isManagedWorktreeRecord(indexedDescriptor),
          dangling: indexedDescriptor.dangling === true,
          unusable: false,
          status: null,
          statusMessage: null,
          lifecyclePhase: null,
          hostLifecycle: null,
        };

  if (snapshot === null && indexedDescriptor !== undefined) {
    snapshot = {
      id: indexedDescriptor.id,
      projectId: indexedDescriptor.projectId,
      hostId: indexedDescriptor.hostId,
      path: indexedDescriptor.path,
      providerId: indexedDescriptor.providerId,
      workspaceProvisionType: indexedDescriptor.workspaceProvisionType ?? null,
      managed: isNonConvertibleManagedRecord(indexedDescriptor),
      isManagedWorktree: isManagedWorktreeRecord(indexedDescriptor),
      dangling: indexedDescriptor.dangling === true,
      unusable: indexedDescriptor.unusableForSpawn === true,
      status: null,
      statusMessage: null,
      lifecyclePhase: null,
      hostLifecycle: null,
    };
  }

  if (snapshot === null && row !== undefined) {
    snapshot = {
      id: row.environmentId,
      projectId: row.claimedProjectId,
      hostId: null,
      path: null,
      providerId: null,
      workspaceProvisionType: null,
      managed: false,
      isManagedWorktree: false,
      dangling: false,
      unusable: false,
      status: null,
      statusMessage: null,
      lifecyclePhase: null,
      hostLifecycle: null,
    };
  }

  if (snapshot === null) {
    throw new Error(
      `Workspace environment ${environment.environmentId} could not be found. Choose another workspace or create a new one.`,
    );
  }

  if (snapshot.dangling) {
    let confirmedMissing = true;
    if (
      verifyPathExists !== undefined &&
      snapshot.hostId !== null &&
      snapshot.path !== null
    ) {
      const exists = await verifyPathExists(snapshot.hostId, snapshot.path).catch(
        () => null,
      );
      if (exists === true) {
        confirmedMissing = false;
      }
    }
    if (confirmedMissing) {
      const where = snapshot.path ?? environment.environmentId;
      throw new Error(
        `The directory for this workspace (${where}) no longer exists on disk. Remove the stale workspace or start in another checkout.`,
      );
    }
  }

  // Enforce virtual filesystem ownership only when the user is in filesystem mode.
  const ownerProjectId = row?.ownerProjectId ?? null;
  if (
    ownershipMode === "filesystem" &&
    ownerProjectId !== null &&
    ownerProjectId !== projectId
  ) {
    throw new Error(
      `This workspace belongs to ${projectLabel(index, ownerProjectId)}, not ${projectLabel(index, projectId)}. ` +
        "Choose the owning project or another workspace.",
    );
  }

  // Personal workspaces cannot be reused across projects as unmanaged directories.
  if (isPersonalEnvironmentRecord(snapshot)) {
    if (snapshot.projectId !== projectId) {
      throw new Error(
        `This personal workspace belongs to ${projectLabel(index, snapshot.projectId)} and cannot be reused under ${projectLabel(index, projectId)}.`,
      );
    }
    if (snapshot.unusable) {
      return {
        environment:
          snapshot.hostId === null
            ? { type: "project-default" }
            : {
                type: "host",
                hostId: snapshot.hostId,
                workspace: { type: "personal" },
              },
        mayCreateEnvironment: true,
      };
    }
    return { environment, mayCreateEnvironment: false };
  }

  const claimedProjectId = row?.claimedProjectId ?? snapshot.projectId;
  const needsCrossProjectRewrite = claimedProjectId !== projectId;
  const needsUnusableRecovery = snapshot.unusable;

  if (!needsCrossProjectRewrite && !needsUnusableRecovery) {
    return { environment, mayCreateEnvironment: false };
  }

  // Step 1: Prefer an existing active environment already filed under `projectId`
  // for the same physical directory (checking index first, then live host list).
  const indexReplacement = activeReplacementFromIndex(
    index,
    ownership,
    row,
    projectId,
  );
  if (
    indexReplacement !== null &&
    indexReplacement !== environment.environmentId
  ) {
    return {
      environment: { type: "reuse", environmentId: indexReplacement },
      mayCreateEnvironment: false,
    };
  }

  // If the index had no descriptor path (or it was truncated/stale), fill in
  // hostId/path from the live record when possible before falling back.
  if (
    (snapshot.hostId === null || snapshot.path === null) &&
    indexedDescriptor === undefined
  ) {
    const live = await readLiveEnvironment(bb, environment.environmentId, retry);
    if (live !== null) snapshot = live;
  }

  const pathSpellings = pathSpellingsForEnvironment(
    index,
    environment.environmentId,
    snapshot.path,
  );
  if (snapshot.hostId !== null && pathSpellings.size > 0) {
    const liveReplacement = await findLiveEnvironmentForProject({
      bb,
      hostId: snapshot.hostId,
      projectId,
      pathSpellings,
      excludeEnvironmentId: environment.environmentId,
      retry,
    });
    if (liveReplacement !== null) {
      return {
        environment: { type: "reuse", environmentId: liveReplacement },
        mayCreateEnvironment: false,
      };
    }
  }

  // Step 2: No active environment exists under `projectId` yet.
  // BB core refuses creating an unmanaged environment inside another project's
  // BB-managed worktree or managed container environment.
  if (needsCrossProjectRewrite && snapshot.managed) {
    throw managedEnvironmentConflictError(
      index,
      projectId,
      claimedProjectId,
      snapshot.isManagedWorktree,
    );
  }

  if (needsUnusableRecovery && snapshot.managed) {
    throw unusableManagedEnvironmentError(snapshot);
  }

  const normalizedPath = normalizeWorkspacePath(snapshot.path);
  if (snapshot.hostId !== null && normalizedPath !== null) {
    const foreignManaged = findForeignManagedWorktreeAtPath({
      index,
      hostId: snapshot.hostId,
      path: normalizedPath,
      projectId,
    });
    if (foreignManaged !== null) {
      throw managedEnvironmentConflictError(
        index,
        projectId,
        foreignManaged.claimedProjectId,
        foreignManaged.isManagedWorktree,
      );
    }
    return {
      environment: buildUnmanagedFallback(snapshot.hostId, normalizedPath),
      mayCreateEnvironment: true,
    };
  }

  if (needsUnusableRecovery) {
    throw new Error(
      "This workspace environment is no longer usable and has no directory path to re-open. Choose another workspace.",
    );
  }

  throw new Error(
    `bb files this workspace under ${projectLabel(index, claimedProjectId)} and it has no directory path to bind under ${projectLabel(index, projectId)}. Start from the project's own checkout.`,
  );
}
