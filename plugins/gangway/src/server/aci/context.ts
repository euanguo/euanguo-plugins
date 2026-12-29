import path from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { isSecretPath } from "../../shared/policy-rules.ts";
import { normalizeComparePath } from "../../shared/runtime-utils.ts";
export { normalizeComparePath };
import type {
  DiffTarget,
  PeerRepoMatch,
  RepoInstance,
  ThreadPeerBinding,
  WorkingFileEntry,
} from "../../shared/types.ts";
import type { GangwayStore } from "../storage.ts";
import type { TopologyRegistry } from "../topology/registry.ts";
import type { HostRpcClient } from "../transfer/transport.ts";

export interface ResolvedThreadContext {
  readonly threadId: string | null;
  readonly projectId: string | null;
  readonly environmentId: string | null;
  readonly hostId: string | null;
  readonly repoPath: string | null;
}

export interface ResolvedPeerTarget {
  readonly repoKey: string | null;
  readonly localInstance: RepoInstance | null;
  readonly peerInstance: RepoInstance;
  readonly peerBranch: string | null;
  readonly matchedGroup: PeerRepoMatch | null;
  readonly binding: ThreadPeerBinding | null;
}

export interface DiffResultPayload {
  readonly target: DiffTarget;
  readonly localHostId: string;
  readonly localRepoPath: string;
  readonly peerHostId: string;
  readonly peerRepoPath: string;
  readonly sourceBranch: string | null;
  readonly aheadCount: number;
  readonly behindCount: number;
  readonly commits: readonly {
    readonly sha: string;
    readonly subject: string;
    readonly authorDateIso: string;
  }[];
  readonly files: readonly WorkingFileEntry[];
  readonly totalFiles: number;
  readonly patch: string | null;
  readonly isBinary: boolean;
  readonly truncated: boolean;
}

export type GangwaySdk = BbPluginApi["sdk"];

function escapeRegexLiteral(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function compileFilterGlob(glob: string): RegExp {
  const normalized = glob.normalize("NFC").replace(/\\/g, "/").replace(/^\/+/, "");
  let source = "^";
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]!;
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        if (normalized[i + 2] === "/") {
          source += "(?:.*/)?";
          i += 2;
        } else {
          source += ".*";
          i += 1;
        }
      } else {
        source += "[^/]*";
      }
    } else if (ch === "?") {
      source += "[^/]";
    } else {
      source += escapeRegexLiteral(ch);
    }
  }
  source += "$";
  return new RegExp(source, "i");
}

export function matchesPathFilters(
  relativePath: string,
  paths?: readonly string[],
  glob?: string,
): boolean {
  const normalized = relativePath.normalize("NFC").replace(/\\/g, "/");
  if (paths && paths.length > 0) {
    const normalizedSet = new Set(
      paths.map((p) => p.normalize("NFC").replace(/\\/g, "/").replace(/^\.\//, "")),
    );
    if (!normalizedSet.has(normalized)) return false;
  }
  if (glob && glob.trim().length > 0) {
    if (!compileFilterGlob(glob.trim()).test(normalized)) return false;
  }
  return true;
}

/**
 * Resolve invoking thread context via `bb.sdk` without reading local filesystem paths.
 * Safe when `bb.sdk` is unavailable or unbound.
 */
export async function resolveThreadContext(
  getSdk: () => GangwaySdk | null,
  input: {
    readonly threadId?: string | null;
    readonly projectId?: string | null;
    readonly explicitHostId?: string | null;
    readonly explicitRepoPath?: string | null;
    readonly signal?: AbortSignal;
  },
): Promise<ResolvedThreadContext> {
  let projectId: string | null = input.projectId?.trim() || null;
  let environmentId: string | null = null;
  let hostId: string | null = input.explicitHostId?.trim() || null;
  let repoPath: string | null = input.explicitRepoPath?.trim() || null;
  const threadId = input.threadId?.trim() || null;

  const sdk = getSdk();
  if (sdk && threadId && (!hostId || !repoPath || !projectId)) {
    try {
      const thread = await sdk.threads.get({ threadId, signal: input.signal });
      if (!projectId && thread.projectId) {
        projectId = thread.projectId;
      }
      if (thread.environmentId) {
        environmentId = thread.environmentId;
        if (!hostId || !repoPath) {
          const env = await sdk.environments.get({
            environmentId: thread.environmentId,
            signal: input.signal,
          });
          if (!hostId && env.hostId) hostId = env.hostId;
          if (!repoPath && env.path) repoPath = env.path;
        }
      }
    } catch {
      // Degrade cleanly; callers report self-correcting hints when coordinates remain missing.
    }
  }

  return {
    threadId,
    projectId,
    environmentId,
    hostId,
    repoPath,
  };
}

/** Resolve server primary host id when initialized, or `null` if unavailable. */
export async function resolvePrimaryHostId(
  getSdk: () => GangwaySdk | null,
): Promise<string | null> {
  const sdk = getSdk();
  if (!sdk) return null;
  try {
    const cfg = await sdk.system.config();
    return cfg.primaryHostId ?? null;
  } catch {
    return null;
  }
}

function findMatchingPeerGroup(
  repos: readonly PeerRepoMatch[],
  hostId: string,
  repoPath: string,
): { group: PeerRepoMatch | null; localInstance: RepoInstance | null } {
  const target = normalizeComparePath(repoPath);
  for (const group of repos) {
    const found = group.instances.find(
      (inst) =>
        inst.hostId === hostId && normalizeComparePath(inst.repoPath) === target,
    );
    if (found) {
      return { group, localInstance: found };
    }
  }
  return { group: null, localInstance: null };
}

function matchesPeerQuery(
  inst: RepoInstance,
  label: string | null,
  query: string,
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return false;
  if (inst.hostId.toLowerCase() === needle) return true;
  if (label && label.toLowerCase() === needle) return true;
  if (label && label.toLowerCase().includes(needle)) return true;
  return inst.hostId.toLowerCase().includes(needle);
}

/**
 * Resolve the peer repository target using explicit `peerHost` (id or label),
 * authoritative SQLite `thread_peer_bindings`, or the sole matched peer.
 * Never reads `thread.pluginMetadata`.
 */
export async function resolvePeerTarget(deps: {
  readonly store: GangwayStore;
  readonly topology: TopologyRegistry;
  readonly localHostId: string;
  readonly localRepoPath: string;
  readonly threadId?: string | null;
  readonly peerHost?: string | null;
  readonly sourceBranch?: string | null;
  readonly signal?: AbortSignal;
}): Promise<
  | { readonly ok: true; readonly target: ResolvedPeerTarget }
  | { readonly ok: false; readonly code: string; readonly message: string; readonly hint: string }
> {
  const binding = deps.threadId ? deps.store.getThreadPeerBinding(deps.threadId) : null;
  const topo = await deps.topology.getTopology({ signal: deps.signal });
  const { group, localInstance } = findMatchingPeerGroup(
    topo.repos,
    deps.localHostId,
    deps.localRepoPath,
  );

  if (group && group.status === "ambiguous") {
    return {
      ok: false,
      code: "AMBIGUOUS_REPO",
      message: `Repository "${deps.localRepoPath}" is marked ambiguous (${group.reason}).`,
      hint: `Link the intended pair manually in the Gangway Mesh page before syncing.`,
    };
  }

  const candidatePeers =
    group && group.status === "matched"
      ? group.instances.filter(
          (inst) =>
            !(
              inst.hostId === deps.localHostId &&
              normalizeComparePath(inst.repoPath) === normalizeComparePath(deps.localRepoPath)
            ),
        )
      : [];

  const machinesById = new Map(topo.machines.map((m) => [m.hostId, m]));

  // 1. Explicit peerHost selector (by hostId or machine label).
  if (deps.peerHost && deps.peerHost.trim().length > 0) {
    const query = deps.peerHost.trim();
    const matchInGroup = candidatePeers.find((inst) =>
      matchesPeerQuery(inst, machinesById.get(inst.hostId)?.label ?? null, query),
    );
    if (matchInGroup) {
      return {
        ok: true,
        target: {
          repoKey: group?.repoKey ?? binding?.repoKey ?? null,
          localInstance,
          peerInstance: matchInGroup,
          peerBranch:
            deps.sourceBranch?.trim() ||
            (binding?.peerHostId === matchInGroup.hostId ? binding.peerBranch : null) ||
            matchInGroup.fingerprint.currentBranch ||
            null,
          matchedGroup: group,
          binding,
        },
      };
    }

    // Also allow explicit match against a sticky binding if topology is stale.
    if (
      binding &&
      matchesPeerQuery(
        {
          instanceId: `${binding.peerHostId}:${binding.peerRepoPath}`,
          hostId: binding.peerHostId,
          repoPath: binding.peerRepoPath,
          displayName: path.basename(binding.peerRepoPath),
          managedEnvironmentId: null,
          projectId: null,
          fingerprint: {
            rootCommitShas: [],
            normalizedRemoteUrl: null,
            isShallow: false,
            dietMode: false,
            headSha: null,
            currentBranch: binding.peerBranch,
            defaultBranch: null,
          },
          dirtyCount: 0,
          untrackedCount: 0,
          lastScannedAtMs: binding.updatedAtMs,
          stale: true,
        },
        machinesById.get(binding.peerHostId)?.label ?? null,
        query,
      )
    ) {
      const peerInstance: RepoInstance =
        deps.store.getRepoInstance(binding.peerHostId, binding.peerRepoPath) ?? {
          instanceId: `${binding.peerHostId}:${binding.peerRepoPath}`,
          hostId: binding.peerHostId,
          repoPath: binding.peerRepoPath,
          displayName: path.basename(binding.peerRepoPath),
          managedEnvironmentId: null,
          projectId: null,
          fingerprint: {
            rootCommitShas: [],
            normalizedRemoteUrl: null,
            isShallow: false,
            dietMode: false,
            headSha: null,
            currentBranch: binding.peerBranch,
            defaultBranch: null,
          },
          dirtyCount: 0,
          untrackedCount: 0,
          lastScannedAtMs: binding.updatedAtMs,
          stale: true,
        };
      return {
        ok: true,
        target: {
          repoKey: binding.repoKey,
          localInstance,
          peerInstance,
          peerBranch: deps.sourceBranch?.trim() || binding.peerBranch || null,
          matchedGroup: group,
          binding,
        },
      };
    }

    const available = candidatePeers.map((p) => p.hostId);
    return {
      ok: false,
      code: "PEER_NOT_FOUND",
      message: `No matched peer repository found for "${query}".`,
      hint:
        available.length > 0
          ? `Available peers: ${available.join(", ")}. Run gangway_inspect({ scope: "topology" }) to inspect all hosts.`
          : `Run gangway_inspect({ scope: "topology" }) or attach a Gangway Peer mention chip first.`,
    };
  }

  // 2. Authoritative SQLite thread_peer_bindings default.
  if (binding) {
    const cachedPeer =
      candidatePeers.find(
        (inst) =>
          inst.hostId === binding.peerHostId &&
          normalizeComparePath(inst.repoPath) === normalizeComparePath(binding.peerRepoPath),
      ) ??
      deps.store.getRepoInstance(binding.peerHostId, binding.peerRepoPath) ?? {
        instanceId: `${binding.peerHostId}:${binding.peerRepoPath}`,
        hostId: binding.peerHostId,
        repoPath: binding.peerRepoPath,
        displayName: path.basename(binding.peerRepoPath),
        managedEnvironmentId: null,
        projectId: null,
        fingerprint: {
          rootCommitShas: [],
          normalizedRemoteUrl: null,
          isShallow: false,
          dietMode: false,
          headSha: null,
          currentBranch: binding.peerBranch,
          defaultBranch: null,
        },
        dirtyCount: 0,
        untrackedCount: 0,
        lastScannedAtMs: binding.updatedAtMs,
        stale: true,
      };
    return {
      ok: true,
      target: {
        repoKey: binding.repoKey,
        localInstance,
        peerInstance: cachedPeer,
        peerBranch: deps.sourceBranch?.trim() || binding.peerBranch || cachedPeer.fingerprint.currentBranch || null,
        matchedGroup: group,
        binding,
      },
    };
  }

  // 3. Unique matched peer auto-selection.
  if (candidatePeers.length === 1) {
    const only = candidatePeers[0]!;
    return {
      ok: true,
      target: {
        repoKey: group?.repoKey ?? null,
        localInstance,
        peerInstance: only,
        peerBranch: deps.sourceBranch?.trim() || only.fingerprint.currentBranch || null,
        matchedGroup: group,
        binding: null,
      },
    };
  }

  if (candidatePeers.length > 1) {
    return {
      ok: false,
      code: "PEER_REQUIRED",
      message: `Multiple peers match this repo (${candidatePeers.map((p) => p.hostId).join(", ")}).`,
      hint: `Specify peerHost explicitly (e.g. "${candidatePeers[0]!.hostId}") or pick a peer in the Composer Gangway menu.`,
    };
  }

  return {
    ok: false,
    code: "NO_PEER_FOUND",
    message: `No paired peer repository found for ${deps.localHostId}:${deps.localRepoPath}.`,
    hint: `Run gangway_inspect({ scope: "topology" }) or use gangway_offload({ action: "migrate_repo" }) to seed a peer copy.`,
  };
}

function diffWorkingEntries(
  peerEntries: readonly WorkingFileEntry[],
  localEntries: readonly WorkingFileEntry[],
): WorkingFileEntry[] {
  const localByPath = new Map(localEntries.map((e) => [e.relativePathNfc, e]));
  const changed: WorkingFileEntry[] = [];
  for (const peer of peerEntries) {
    if (peer.isSubmodule || isSecretPath(peer.relativePathNfc)) continue;
    const local = localByPath.get(peer.relativePathNfc);
    const identical =
      local &&
      local.status === peer.status &&
      peer.sha256 !== null &&
      local.sha256 === peer.sha256 &&
      local.mode === peer.mode;
    if (!identical) {
      changed.push(peer);
    }
  }
  return changed;
}

/**
 * Shared diff reader for UI RPC (`diffGet`), ACI tool (`gangway_diff`), and CLI (`bb gangway diff`).
 */
export async function readDiffSummary(deps: {
  readonly hostClient: HostRpcClient;
  readonly ignoreGlobs: readonly string[];
  readonly localHostId: string;
  readonly localRepoPath: string;
  readonly peerHostId: string;
  readonly peerRepoPath: string;
  readonly target: DiffTarget;
  readonly sourceBranch?: string | null;
  readonly paths?: readonly string[];
  readonly glob?: string;
  readonly filePath?: string | null;
  readonly statOnly?: boolean;
  readonly offset?: number;
  readonly limit?: number;
  readonly maxPatchBytes?: number;
  readonly signal?: AbortSignal;
}): Promise<DiffResultPayload> {
  const offset = Math.max(0, Math.floor(deps.offset ?? 0));
  const limit = Math.min(200, Math.max(1, Math.floor(deps.limit ?? 20)));
  const maxPatchBytes = Math.min(1_000_000, Math.max(1024, deps.maxPatchBytes ?? 200_000));
  const timeoutMs = 120_000;

  if (deps.target === "commits") {
    const localInfo = await deps.hostClient.call(
      "inspectRepo",
      { repoPath: deps.localRepoPath, includeRefs: false, includeHaveShas: true, maxRefs: 500 },
      { hostId: deps.localHostId, signal: deps.signal, timeoutMs },
    );
    const sourceRef = deps.sourceBranch?.trim()
      ? deps.sourceBranch.trim().startsWith("refs/")
        ? deps.sourceBranch.trim()
        : `refs/heads/${deps.sourceBranch.trim()}`
      : "HEAD";

    const diffRes = await deps.hostClient.call(
      "readDiff",
      {
        repoPath: deps.peerRepoPath,
        target: "commits",
        sourceRef,
        baseShas: localInfo.haveShas,
        statOnly: deps.statOnly ?? false,
        maxBytes: maxPatchBytes,
      },
      { hostId: deps.peerHostId, signal: deps.signal, timeoutMs },
    );

    const slicedCommits = diffRes.commits.slice(offset, offset + limit);
    return {
      target: "commits",
      localHostId: deps.localHostId,
      localRepoPath: deps.localRepoPath,
      peerHostId: deps.peerHostId,
      peerRepoPath: deps.peerRepoPath,
      sourceBranch: deps.sourceBranch ?? null,
      aheadCount: diffRes.aheadCount,
      behindCount: diffRes.behindCount,
      commits: slicedCommits,
      files: [],
      totalFiles: diffRes.commits.length,
      patch: deps.statOnly ? null : diffRes.patch,
      isBinary: diffRes.isBinary,
      truncated: diffRes.truncated || offset + slicedCommits.length < diffRes.commits.length,
    };
  }

  if (deps.target === "file") {
    const targetFile = deps.filePath ?? deps.paths?.[0] ?? null;
    if (!targetFile) {
      throw new Error('filePath is required when target is "file".');
    }
    if (isSecretPath(targetFile)) {
      throw new Error(`SECRET_BLOCKED: Refusing to diff secret path "${targetFile}".`);
    }
    const diffRes = await deps.hostClient.call(
      "readDiff",
      {
        repoPath: deps.peerRepoPath,
        target: "file",
        filePath: targetFile,
        statOnly: deps.statOnly ?? false,
        maxBytes: maxPatchBytes,
      },
      { hostId: deps.peerHostId, signal: deps.signal, timeoutMs },
    );
    return {
      target: "file",
      localHostId: deps.localHostId,
      localRepoPath: deps.localRepoPath,
      peerHostId: deps.peerHostId,
      peerRepoPath: deps.peerRepoPath,
      sourceBranch: deps.sourceBranch ?? null,
      aheadCount: diffRes.aheadCount,
      behindCount: diffRes.behindCount,
      commits: [],
      files: [],
      totalFiles: 1,
      patch: deps.statOnly ? null : diffRes.patch,
      isBinary: diffRes.isBinary,
      truncated: diffRes.truncated,
    };
  }

  // target === "working_tree"
  const extraIgnoreGlobs = deps.ignoreGlobs.map((g) => g.trim()).filter(Boolean);
  const peerManifest = await deps.hostClient.call(
    "collectFileManifest",
    {
      repoPath: deps.peerRepoPath,
      ...(deps.paths && deps.paths.length > 0 ? { paths: [...deps.paths] } : {}),
      extraIgnoreGlobs,
      includeUntracked: true,
    },
    { hostId: deps.peerHostId, signal: deps.signal, timeoutMs },
  );

  const filteredPeerEntries = peerManifest.entries.filter((e) =>
    matchesPathFilters(e.relativePathNfc, deps.paths, deps.glob),
  );
  const probePaths = filteredPeerEntries
    .filter((e) => !e.isSubmodule && !isSecretPath(e.relativePathNfc))
    .map((e) => e.relativePathNfc);

  const localManifest =
    probePaths.length > 0
      ? await deps.hostClient.call(
          "collectFileManifest",
          {
            repoPath: deps.localRepoPath,
            baseRef: "HEAD",
            probePaths,
            extraIgnoreGlobs,
            includeUntracked: true,
          },
          { hostId: deps.localHostId, signal: deps.signal, timeoutMs },
        )
      : {
          repoPath: deps.localRepoPath,
          headSha: null,
          entries: [] as WorkingFileEntry[],
          skippedSecretCount: 0,
          skippedIgnoredCount: 0,
          skippedSubmoduleCount: 0,
          truncated: false,
        };

  const changedFiles = diffWorkingEntries(filteredPeerEntries, localManifest.entries);
  const slicedFiles = changedFiles.slice(offset, offset + limit);

  let patch: string | null = null;
  let truncated =
    peerManifest.truncated || offset + slicedFiles.length < changedFiles.length;
  let isBinary = false;

  if (!deps.statOnly && slicedFiles.length > 0) {
    const patchRes = await deps.hostClient.call(
      "readDiff",
      {
        repoPath: deps.peerRepoPath,
        target: "working_tree",
        paths: slicedFiles.map((f) => f.relativePathNfc),
        statOnly: false,
        maxBytes: maxPatchBytes,
      },
      { hostId: deps.peerHostId, signal: deps.signal, timeoutMs },
    );
    patch = patchRes.patch;
    isBinary = patchRes.isBinary;
    truncated = truncated || patchRes.truncated;
  }

  return {
    target: "working_tree",
    localHostId: deps.localHostId,
    localRepoPath: deps.localRepoPath,
    peerHostId: deps.peerHostId,
    peerRepoPath: deps.peerRepoPath,
    sourceBranch: deps.sourceBranch ?? null,
    aheadCount: 0,
    behindCount: 0,
    commits: [],
    files: slicedFiles,
    totalFiles: changedFiles.length,
    patch,
    isBinary,
    truncated,
  };
}
