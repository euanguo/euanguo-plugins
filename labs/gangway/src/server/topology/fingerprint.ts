import { createHash } from "node:crypto";
import type { PeerRepoMatch, RepoInstance } from "../../shared/types.ts";
import type { ManualRepoLinkRecord } from "../storage.ts";

/**
 * Normalize SSH/HTTPS/git remote URLs for safe cross-machine comparison.
 * Strips credentials, default ports, trailing slashes, and `.git` suffix.
 */
export function normalizeRemoteUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // SCP-style SSH remote: [user@]host:owner/repo[.git]
  const scpMatch = /^(?:[^@/\s]+@)?([a-zA-Z0-9.-]+):([^\s/].*)$/.exec(trimmed);
  if (scpMatch && !trimmed.includes("://")) {
    const host = scpMatch[1]!.toLowerCase();
    const repoPath = normalizeRemotePath(scpMatch[2]!);
    if (!repoPath) return null;
    return `${host}/${repoPath}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol === "file:") {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (!host) return null;

  const isDefaultPort =
    !parsed.port ||
    (protocol === "ssh:" && parsed.port === "22") ||
    (protocol === "https:" && parsed.port === "443") ||
    (protocol === "http:" && parsed.port === "80") ||
    (protocol === "git:" && parsed.port === "9418");

  const authority = isDefaultPort ? host : `${host}:${parsed.port}`;
  const repoPath = normalizeRemotePath(parsed.pathname);
  if (!repoPath) return null;
  return `${authority}/${repoPath}`;
}

function normalizeRemotePath(rawPath: string): string | null {
  const cleaned = rawPath
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
  return cleaned.length > 0 ? cleaned.toLowerCase() : null;
}

function shortHash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex").slice(0, 12);
}

function getNormalizedRootSet(instance: RepoInstance): Set<string> {
  const roots = new Set<string>();
  for (const sha of instance.fingerprint.rootCommitShas) {
    const clean = sha.trim().toLowerCase();
    if (clean) roots.add(clean);
  }
  return roots;
}

function getNormalizedRemote(instance: RepoInstance): string | null {
  return normalizeRemoteUrl(instance.fingerprint.normalizedRemoteUrl);
}

function hasSharedRoot(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  for (const root of a) {
    if (b.has(root)) return true;
  }
  return false;
}

function hasRemoteConflict(a: RepoInstance, b: RepoInstance): boolean {
  const remoteA = getNormalizedRemote(a);
  const remoteB = getNormalizedRemote(b);
  return Boolean(remoteA && remoteB && remoteA !== remoteB);
}

function buildGroupKey(
  prefix: string,
  instances: readonly RepoInstance[],
  manualRepoKey?: string | null,
): string {
  if (manualRepoKey && manualRepoKey.trim().length > 0) {
    return manualRepoKey.trim().slice(0, 256);
  }
  const allRoots = new Set<string>();
  for (const inst of instances) {
    for (const r of getNormalizedRootSet(inst)) {
      allRoots.add(r);
    }
  }
  if (allRoots.size > 0 && prefix !== "ambiguous") {
    const firstRoot = [...allRoots].sort()[0]!;
    return `${prefix}:root-${firstRoot.slice(0, 12)}`;
  }
  const remotes = [
    ...new Set(
      instances
        .map((i) => getNormalizedRemote(i))
        .filter((u): u is string => u !== null),
    ),
  ].sort();
  if (remotes.length === 1 && prefix !== "ambiguous") {
    return `${prefix}:remote-${shortHash(remotes[0]!)}`;
  }
  const ids = instances
    .map((i) => i.instanceId)
    .sort()
    .join("|");
  return `${prefix}:${shortHash(ids)}`;
}

function pairKey(idA: string, idB: string): string {
  return idA <= idB ? `${idA}\0${idB}` : `${idB}\0${idA}`;
}

function distinctHostCount(instances: readonly RepoInstance[]): number {
  return new Set(instances.map((i) => i.hostId)).size;
}

/**
 * Composite multi-machine repository fingerprint pairing algorithm.
 *
 * Rules:
 * 1. Manual links (`manual_repo_links`) always force `matched`.
 * 2. Both repos have non-empty `normalizedRemoteUrl` and they disagree ->
 *    NEVER auto-pair on `rootCommitShas` overlap; surface as `ambiguous`.
 * 3. Shared non-empty `rootCommitShas` with no remote conflict -> `matched`
 *    (across >= 2 distinct hosts; single-host clones stay `unmatched`).
 * 4. Unborn empty repo (`rootCommitShas = []`) with identical non-empty
 *    `normalizedRemoteUrl` -> `matched` (across >= 2 distinct hosts).
 * 5. Single-host instance only -> `unmatched`.
 */
export function matchPeerRepos(
  instances: readonly RepoInstance[],
  manualLinks: readonly ManualRepoLinkRecord[] = [],
): PeerRepoMatch[] {
  const n = instances.length;
  if (n === 0) return [];

  const sorted = [...instances].sort((a, b) => a.instanceId.localeCompare(b.instanceId));
  const indexById = new Map<string, number>();
  const rootsByIdx: Set<string>[] = [];
  const remotesByIdx: (string | null)[] = [];

  for (let i = 0; i < n; i += 1) {
    const inst = sorted[i]!;
    indexById.set(inst.instanceId, i);
    rootsByIdx.push(getNormalizedRootSet(inst));
    remotesByIdx.push(getNormalizedRemote(inst));
  }

  // Build manual link lookup between currently known instances.
  const manualPairMap = new Map<string, ManualRepoLinkRecord>();
  for (const link of manualLinks) {
    if (indexById.has(link.instanceAId) && indexById.has(link.instanceBId)) {
      manualPairMap.set(pairKey(link.instanceAId, link.instanceBId), link);
    }
  }

  // Disjoint Set Union (Union-Find) for matched components.
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    let cur = x;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]!]!;
      cur = parent[cur]!;
    }
    return cur;
  };
  const membersOf = (root: number): number[] => {
    const out: number[] = [];
    for (let i = 0; i < n; i += 1) {
      if (find(i) === root) out.push(i);
    }
    return out;
  };

  const componentHasManualLink = (idxs: readonly number[]): ManualRepoLinkRecord | null => {
    for (let i = 0; i < idxs.length; i += 1) {
      for (let j = i + 1; j < idxs.length; j += 1) {
        const hit = manualPairMap.get(pairKey(sorted[idxs[i]!]!.instanceId, sorted[idxs[j]!]!.instanceId));
        if (hit) return hit;
      }
    }
    return null;
  };

  const componentsCanAutoMerge = (rootA: number, rootB: number): boolean => {
    const memA = membersOf(rootA);
    const memB = membersOf(rootB);
    for (const a of memA) {
      for (const b of memB) {
        if (hasRemoteConflict(sorted[a]!, sorted[b]!)) {
          return false;
        }
      }
    }
    return true;
  };

  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (ra < rb) parent[rb] = ra;
    else parent[ra] = rb;
  };

  // Phase 1: Apply explicit manual links first (always authoritative).
  for (const link of manualPairMap.values()) {
    const ia = indexById.get(link.instanceAId)!;
    const ib = indexById.get(link.instanceBId)!;
    union(ia, ib);
  }

  // Phase 2: Collect conflict pairs and safe auto-match edges.
  const conflictPairs: Array<[number, number]> = [];
  const autoReasonByPair = new Map<string, string>();

  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const instA = sorted[i]!;
      const instB = sorted[j]!;
      const pk = pairKey(instA.instanceId, instB.instanceId);
      if (manualPairMap.has(pk)) continue;

      const rootsA = rootsByIdx[i]!;
      const rootsB = rootsByIdx[j]!;
      const remoteA = remotesByIdx[i]!;
      const remoteB = remotesByIdx[j]!;
      const sharedRoot = hasSharedRoot(rootsA, rootsB);
      const remoteConflict = Boolean(remoteA && remoteB && remoteA !== remoteB);
      const sameRemote = Boolean(remoteA && remoteB && remoteA === remoteB);
      const eitherUnborn = rootsA.size === 0 || rootsB.size === 0;

      // Rule 1: conflicting non-empty remotes NEVER auto-pair.
      if (remoteConflict) {
        if (sharedRoot) {
          conflictPairs.push([i, j]);
        }
        continue;
      }

      // Rule 2: shared root commit(s) and no remote conflict.
      if (sharedRoot) {
        if (componentsCanAutoMerge(find(i), find(j))) {
          union(i, j);
          autoReasonByPair.set(pk, "Matched by shared root commit history with compatible remotes.");
        } else {
          conflictPairs.push([i, j]);
        }
        continue;
      }

      // Rule 3: unborn empty repo(s) sharing the exact same normalized remote URL.
      if (eitherUnborn && sameRemote) {
        if (componentsCanAutoMerge(find(i), find(j))) {
          union(i, j);
          autoReasonByPair.set(pk, "Matched unborn repository by identical normalized remote URL.");
        } else {
          conflictPairs.push([i, j]);
        }
        continue;
      }

      // Disjoint non-empty histories claiming the same remote URL -> ambiguous.
      if (!eitherUnborn && sameRemote) {
        conflictPairs.push([i, j]);
      }
    }
  }

  // Group components.
  const compMap = new Map<number, number[]>();
  for (let i = 0; i < n; i += 1) {
    const r = find(i);
    const list = compMap.get(r);
    if (list) list.push(i);
    else compMap.set(r, [i]);
  }

  const results: PeerRepoMatch[] = [];
  const emittedAmbiguousMembers = new Set<number>();

  // Group conflicting components into ambiguous clusters when they are not already
  // part of a multi-host matched component.
  const compConflictParent = new Map<number, number>();
  for (const r of compMap.keys()) compConflictParent.set(r, r);
  const findConf = (x: number): number => {
    let cur = x;
    while (compConflictParent.get(cur) !== cur) {
      const next = compConflictParent.get(compConflictParent.get(cur)!)!;
      compConflictParent.set(cur, next);
      cur = next;
    }
    return cur;
  };
  const activeConflicts = conflictPairs.filter(([a, b]) => find(a) !== find(b));
  for (const [a, b] of activeConflicts) {
    const ra = findConf(find(a));
    const rb = findConf(find(b));
    if (ra !== rb) {
      if (ra < rb) compConflictParent.set(rb, ra);
      else compConflictParent.set(ra, rb);
    }
  }

  const conflictClusters = new Map<number, Set<number>>();
  for (const [a, b] of activeConflicts) {
    const root = findConf(find(a));
    let set = conflictClusters.get(root);
    if (!set) {
      set = new Set<number>();
      conflictClusters.set(root, set);
    }
    for (const m of compMap.get(find(a)) ?? []) set.add(m);
    for (const m of compMap.get(find(b)) ?? []) set.add(m);
  }

  // Emit matched groups first (components with manual link OR >=2 hosts).
  const emittedComponents = new Set<number>();
  for (const [root, idxs] of compMap) {
    const groupInsts = idxs.map((i) => sorted[i]!);
    const manual = componentHasManualLink(idxs);
    if (manual) {
      emittedComponents.add(root);
      results.push({
        repoKey: buildGroupKey("repo", groupInsts, manual.repoKey),
        status: "matched",
        reason: "Manually linked repositories.",
        manualLinkId: manual.linkId,
        instances: groupInsts,
      });
      continue;
    }
    if (groupInsts.length >= 2 && distinctHostCount(groupInsts) >= 2) {
      emittedComponents.add(root);
      let reason = "Matched by shared root commit history with compatible remotes.";
      for (let i = 0; i < idxs.length; i += 1) {
        for (let j = i + 1; j < idxs.length; j += 1) {
          const r = autoReasonByPair.get(pairKey(sorted[idxs[i]!]!.instanceId, sorted[idxs[j]!]!.instanceId));
          if (r && r.includes("unborn")) {
            reason = r;
          }
        }
      }
      results.push({
        repoKey: buildGroupKey("repo", groupInsts),
        status: "matched",
        reason,
        manualLinkId: null,
        instances: groupInsts,
      });
    }
  }

  // Emit ambiguous clusters (conflicts never auto-pair!).
  for (const memberSet of conflictClusters.values()) {
    const memberIdxs = [...memberSet].sort((a, b) => a - b);
    const groupInsts = memberIdxs.map((i) => sorted[i]!);
    const remotes = new Set(groupInsts.map((i) => getNormalizedRemote(i)).filter(Boolean));
    const reason =
      remotes.size > 1
        ? "Root commits overlap but normalized remote URLs disagree; automatic pairing refused until linked manually."
        : "Normalized remote URL matches but root commit histories diverge; link manually if expected.";
    results.push({
      repoKey: buildGroupKey("ambiguous", groupInsts),
      status: "ambiguous",
      reason,
      manualLinkId: null,
      instances: groupInsts,
    });
    for (const idx of memberIdxs) {
      emittedAmbiguousMembers.add(idx);
    }
  }

  // Emit remaining unmatched single-host instances.
  for (const [root, idxs] of compMap) {
    if (emittedComponents.has(root)) continue;
    if (idxs.every((i) => emittedAmbiguousMembers.has(i))) continue;
    const groupInsts = idxs.map((i) => sorted[i]!);
    results.push({
      repoKey: buildGroupKey("single", groupInsts),
      status: "unmatched",
      reason:
        groupInsts.length === 1
          ? "Only discovered on a single machine."
          : "Only discovered across paths on a single machine.",
      manualLinkId: null,
      instances: groupInsts,
    });
  }

  results.sort((a, b) => a.repoKey.localeCompare(b.repoKey));
  return results;
}
