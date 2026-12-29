import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";
import {
  DEFAULT_IGNORED_DIRS,
  isIgnoredPath,
  isSecretPath,
  normalizeRelativePosixPath,
  normalizeRemoteUrl,
} from "../shared/policy-rules.ts";
import type { RepoFingerprint } from "../shared/types.ts";
import {
  assertSafeRefArg,
  fileHasNulInHead,
  filterExistingCommitShas,
  GitExecError,
  isInsideDirectory,
  resolveContainedRealPath,
  runGit,
  runGitBuffer,
  runGitCountStdoutBytes,
  sliceUtf8Buffer,
} from "./git-exec.ts";

const EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const IGNORED_DIR_SET = new Set<string>(DEFAULT_IGNORED_DIRS);

export interface ScannedRepoOutput {
  repoPath: string;
  displayName: string;
  fingerprint: {
    rootCommitShas: string[];
    normalizedRemoteUrl: string | null;
    isShallow: boolean;
    dietMode: boolean;
    headSha: string | null;
    currentBranch: string | null;
    defaultBranch: string | null;
  };
  dirtyCount: number;
  untrackedCount: number;
  scannedAtMs: number;
}

export function countPorcelainStatus(porcelainZ: string): {
  readonly dirtyCount: number;
  readonly untrackedCount: number;
} {
  if (!porcelainZ) return { dirtyCount: 0, untrackedCount: 0 };
  const tokens = porcelainZ.split("\0");
  let dirtyCount = 0;
  let untrackedCount = 0;
  let i = 0;
  while (i < tokens.length) {
    const record = tokens[i] ?? "";
    i += 1;
    if (record.length < 4) continue;
    const xy = record.slice(0, 2);
    if (xy === "??") {
      untrackedCount += 1;
    } else {
      dirtyCount += 1;
      if (xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") {
        // Rename/copy records carry an extra NUL-terminated original path token.
        i += 1;
      }
    }
  }
  return { dirtyCount, untrackedCount };
}

export async function probeRepoFingerprint(
  repoPath: string,
  signal?: AbortSignal,
): Promise<RepoFingerprint> {
  const [rootsRes, remoteRes, shallowRes, dietRes, headRes, branchRes, originHeadRes] =
    await Promise.all([
      runGit({
        cwd: repoPath,
        args: ["rev-list", "--max-parents=0", "--branches", "--tags"],
        allowNonZeroExit: true,
        ...(signal ? { signal } : {}),
      }),
      runGit({
        cwd: repoPath,
        args: ["config", "--get", "remote.origin.url"],
        allowNonZeroExit: true,
        ...(signal ? { signal } : {}),
      }),
      runGit({
        cwd: repoPath,
        args: ["rev-parse", "--is-shallow-repository"],
        allowNonZeroExit: true,
        ...(signal ? { signal } : {}),
      }),
      runGit({
        cwd: repoPath,
        args: ["config", "--get", "gangway.diet"],
        allowNonZeroExit: true,
        ...(signal ? { signal } : {}),
      }),
      runGit({
        cwd: repoPath,
        args: ["rev-parse", "--verify", "--quiet", "HEAD"],
        allowNonZeroExit: true,
        ...(signal ? { signal } : {}),
      }),
      runGit({
        cwd: repoPath,
        args: ["symbolic-ref", "--quiet", "--short", "HEAD"],
        allowNonZeroExit: true,
        ...(signal ? { signal } : {}),
      }),
      runGit({
        cwd: repoPath,
        args: ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
        allowNonZeroExit: true,
        ...(signal ? { signal } : {}),
      }),
    ]);

  const headShaRaw = headRes.exitCode === 0 ? headRes.stdout.trim() : "";
  const headSha = /^[0-9a-f]{40,64}$/i.test(headShaRaw) ? headShaRaw : null;

  const rootSet = new Set<string>();
  if (rootsRes.exitCode === 0) {
    for (const line of rootsRes.stdout.split(/\r?\n/)) {
      const sha = line.trim();
      if (/^[0-9a-f]{40,64}$/i.test(sha)) rootSet.add(sha);
    }
  }
  if (rootSet.size === 0 && headSha !== null) {
    const headRootsRes = await runGit({
      cwd: repoPath,
      args: ["rev-list", "--max-parents=0", headSha],
      allowNonZeroExit: true,
      ...(signal ? { signal } : {}),
    });
    if (headRootsRes.exitCode === 0) {
      for (const line of headRootsRes.stdout.split(/\r?\n/)) {
        const sha = line.trim();
        if (/^[0-9a-f]{40,64}$/i.test(sha)) rootSet.add(sha);
      }
    }
  }
  const rootCommitShas = [...rootSet].sort().slice(0, 64);

  const currentBranchRaw = branchRes.exitCode === 0 ? branchRes.stdout.trim() : "";
  const currentBranch = currentBranchRaw.length > 0 ? currentBranchRaw.slice(0, 256) : null;

  let defaultBranch: string | null = null;
  if (originHeadRes.exitCode === 0) {
    const raw = originHeadRes.stdout.trim();
    if (raw.startsWith("origin/")) {
      defaultBranch = raw.slice("origin/".length) || null;
    } else if (raw.length > 0) {
      defaultBranch = raw;
    }
  }
  if (defaultBranch === null) {
    const checkMain = await runGit({
      cwd: repoPath,
      args: ["rev-parse", "--verify", "--quiet", "refs/heads/main"],
      allowNonZeroExit: true,
      ...(signal ? { signal } : {}),
    });
    if (checkMain.exitCode === 0) {
      defaultBranch = "main";
    } else {
      const checkMaster = await runGit({
        cwd: repoPath,
        args: ["rev-parse", "--verify", "--quiet", "refs/heads/master"],
        allowNonZeroExit: true,
        ...(signal ? { signal } : {}),
      });
      defaultBranch = checkMaster.exitCode === 0 ? "master" : currentBranch;
    }
  }

  return {
    rootCommitShas,
    normalizedRemoteUrl:
      remoteRes.exitCode === 0 ? normalizeRemoteUrl(remoteRes.stdout) : null,
    isShallow: shallowRes.exitCode === 0 && shallowRes.stdout.trim() === "true",
    dietMode: dietRes.exitCode === 0 && dietRes.stdout.trim().toLowerCase() === "true",
    headSha,
    currentBranch,
    defaultBranch: defaultBranch ? defaultBranch.slice(0, 256) : null,
  };
}

async function probeSingleRepo(
  repoPath: string,
  signal?: AbortSignal,
): Promise<ScannedRepoOutput> {
  const [fingerprint, statusRes] = await Promise.all([
    probeRepoFingerprint(repoPath, signal),
    runGit({
      cwd: repoPath,
      args: ["status", "--porcelain=v1", "-z", "-uall"],
      allowNonZeroExit: true,
      ...(signal ? { signal } : {}),
    }),
  ]);
  const counts = statusRes.exitCode === 0
    ? countPorcelainStatus(statusRes.stdout)
    : { dirtyCount: 0, untrackedCount: 0 };

  return {
    repoPath: path.resolve(repoPath),
    displayName: path.basename(path.resolve(repoPath)) || path.resolve(repoPath),
    fingerprint: {
      rootCommitShas: [...fingerprint.rootCommitShas],
      normalizedRemoteUrl: fingerprint.normalizedRemoteUrl,
      isShallow: fingerprint.isShallow,
      dietMode: fingerprint.dietMode,
      headSha: fingerprint.headSha,
      currentBranch: fingerprint.currentBranch,
      defaultBranch: fingerprint.defaultBranch,
    },
    dirtyCount: counts.dirtyCount,
    untrackedCount: counts.untrackedCount,
    scannedAtMs: Date.now(),
  };
}

function hasGitMarker(dirPath: string): boolean {
  try {
    const stat = lstatSync(path.join(dirPath, ".git"));
    return stat.isDirectory() || stat.isFile();
  } catch {
    return false;
  }
}

export async function scanRepos(
  input: {
    readonly searchRoots: readonly string[];
    readonly maxDepth?: number;
    readonly maxRepos?: number;
  },
  signal?: AbortSignal,
): Promise<{ repos: ScannedRepoOutput[]; truncated: boolean }> {
  const maxDepth = input.maxDepth ?? 4;
  const maxRepos = input.maxRepos ?? 100;
  const repos: ScannedRepoOutput[] = [];
  const visitedDirs = new Set<string>();
  const seenRepos = new Set<string>();
  let truncated = false;

  for (const rawRoot of input.searchRoots) {
    if (signal?.aborted) break;
    if (repos.length >= maxRepos) {
      truncated = true;
      break;
    }

    let realRoot: string;
    try {
      const stat = lstatSync(rawRoot);
      if (!stat.isDirectory() && !stat.isSymbolicLink()) continue;
      realRoot = realpathSync(rawRoot);
    } catch {
      continue;
    }

    const queue: Array<{ dir: string; realDir: string; depth: number }> = [
      { dir: path.resolve(rawRoot), realDir: realRoot, depth: 0 },
    ];

    while (queue.length > 0) {
      if (signal?.aborted) break;
      const current = queue.shift()!;
      if (visitedDirs.has(current.realDir)) continue;
      visitedDirs.add(current.realDir);

      if (hasGitMarker(current.realDir)) {
        if (!seenRepos.has(current.realDir)) {
          if (repos.length >= maxRepos) {
            truncated = true;
            break;
          }
          seenRepos.add(current.realDir);
          try {
            const info = await probeSingleRepo(current.realDir, signal);
            repos.push(info);
          } catch {
            /* skip unreadable/broken repositories during discovery */
          }
        }
        continue;
      }

      if (current.depth >= maxDepth) continue;

      let entries;
      try {
        entries = readdirSync(current.realDir, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of entries) {
        if (IGNORED_DIR_SET.has(entry.name)) continue;
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        const childPath = path.join(current.realDir, entry.name);
        let childReal: string;
        try {
          childReal = realpathSync(childPath);
          const stat = lstatSync(childReal);
          if (!stat.isDirectory()) continue;
        } catch {
          continue;
        }
        // Reject symlinks escaping the configured searchRoot.
        if (!isInsideDirectory(realRoot, childReal)) continue;
        if (!visitedDirs.has(childReal)) {
          queue.push({ dir: childPath, realDir: childReal, depth: current.depth + 1 });
        }
      }
    }
  }

  return { repos, truncated };
}

const EXACT_ESTIMATE_MAX_COMMITS = 500;
const EXACT_ESTIMATE_TIMEOUT_MS = 5_000;

async function estimateRefObjects(
  repoPath: string,
  wantRef: string,
  haveShas: readonly string[],
  shallowDepth: number | undefined,
  signal?: AbortSignal,
): Promise<{ commitCount: number; rawBytes: number; approximate: boolean }> {
  const safeWant = assertSafeRefArg(wantRef, "wantRef");
  const wantCheck = await runGit({
    cwd: repoPath,
    args: ["rev-parse", "--verify", "--quiet", `${safeWant}^{commit}`],
    allowNonZeroExit: true,
    ...(signal ? { signal } : {}),
  });
  if (wantCheck.exitCode !== 0) {
    return { commitCount: 0, rawBytes: 0, approximate: false };
  }

  const validHaves = await filterExistingCommitShas(repoPath, haveShas, signal);
  const stdin = `${[safeWant, ...validHaves.map((s) => `^${s}`)].join("\n")}\n`;

  const countArgs = ["rev-list", "--count"];
  if (shallowDepth !== undefined) countArgs.push(`--max-count=${shallowDepth}`);
  countArgs.push("--stdin");
  const countRes = await runGit({
    cwd: repoPath,
    args: countArgs,
    stdin,
    allowNonZeroExit: true,
    ...(signal ? { signal } : {}),
  });
  const commitCount =
    countRes.exitCode === 0 ? Number.parseInt(countRes.stdout.trim(), 10) || 0 : 0;
  if (commitCount === 0) {
    return { commitCount: 0, rawBytes: 0, approximate: false };
  }

  // Exact zero-disk streaming bundle/pack size for routine incremental ranges (<=500 commits).
  // Avoids loose-object `%(objectsize:disk)` 5x-6x overestimates and is faster than cat-file.
  if (commitCount <= EXACT_ESTIMATE_MAX_COMMITS) {
    try {
      const exactArgs =
        shallowDepth === undefined
          ? ["bundle", "create", "-", "--stdin"]
          : validHaves.length > 0
            ? ["bundle", "create", "-", `--max-count=${shallowDepth}`, "--stdin"]
            : ["pack-objects", "--revs", "--stdout", "--delta-base-offset", "--quiet", `--max-count=${shallowDepth}`];
      const exactRes = await runGitCountStdoutBytes({
        cwd: repoPath,
        args: exactArgs,
        stdin,
        allowNonZeroExit: true,
        timeoutMs: EXACT_ESTIMATE_TIMEOUT_MS,
        ...(signal ? { signal } : {}),
      });
      if (exactRes.exitCode === 0 && exactRes.stdoutBytes > 0) {
        return { commitCount, rawBytes: exactRes.stdoutBytes, approximate: false };
      }
      if (
        /empty bundle/i.test(exactRes.stderr) ||
        /refusing to create empty/i.test(exactRes.stderr)
      ) {
        return { commitCount: 0, rawBytes: 0, approximate: false };
      }
    } catch {
      // Timed out or unsupported; fall through to conservative object-size estimate below.
    }
  }

  const objArgs = ["rev-list", "--objects"];
  if (shallowDepth !== undefined) objArgs.push(`--max-count=${shallowDepth}`);
  objArgs.push("--stdin");
  const objRes = await runGit({
    cwd: repoPath,
    args: objArgs,
    stdin,
    allowNonZeroExit: true,
    ...(signal ? { signal } : {}),
  });
  if (objRes.exitCode !== 0 || !objRes.stdout.trim()) {
    return { commitCount, rawBytes: 0, approximate: true };
  }

  const uniqueOids = [
    ...new Set(
      objRes.stdout
        .split(/\r?\n/)
        .map((line) => line.split(" ")[0]?.trim() ?? "")
        .filter((oid) => /^[0-9a-f]{40,64}$/i.test(oid)),
    ),
  ];
  if (uniqueOids.length === 0) {
    return { commitCount, rawBytes: 0, approximate: true };
  }

  const sizeRes = await runGit({
    cwd: repoPath,
    args: ["cat-file", "--batch-check=%(objectsize:disk)"],
    stdin: `${uniqueOids.join("\n")}\n`,
    allowNonZeroExit: true,
    ...(signal ? { signal } : {}),
  });
  let rawBytes = 0;
  if (sizeRes.exitCode === 0) {
    for (const line of sizeRes.stdout.split(/\r?\n/)) {
      const parsed = Number.parseInt(line.trim(), 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        rawBytes += parsed;
      }
    }
  }
  return { commitCount, rawBytes, approximate: true };
}

export async function inspectRepo(
  input: {
    readonly repoPath: string;
    readonly includeRefs?: boolean;
    readonly includeHaveShas?: boolean;
    readonly maxRefs?: number;
    readonly estimateWantRef?: string;
    readonly estimateHaveShas?: readonly string[];
    readonly estimateShallowDepth?: number;
  },
  signal?: AbortSignal,
): Promise<{
  repo: ScannedRepoOutput;
  refs: Array<{ name: string; sha: string; isHead: boolean }>;
  haveShas: string[];
  haveShasTruncated?: boolean;
  estimatedCommitCount?: number;
  estimatedCommitBytes?: number;
  estimatedCommitApproximate?: boolean;
}> {
  const resolvedInput = path.resolve(input.repoPath);
  const topRes = await runGit({
    cwd: resolvedInput,
    args: ["rev-parse", "--show-toplevel"],
    ...(signal ? { signal } : {}),
  });
  if (topRes.exitCode !== 0) {
    throw new GitExecError("GIT_FAILED", `Not a git repository: ${resolvedInput}`);
  }
  let repoPath = resolvedInput;
  try {
    repoPath = realpathSync(resolvedInput);
  } catch {
    repoPath = resolvedInput;
  }

  const repo = await probeSingleRepo(repoPath, signal);
  const includeRefs = input.includeRefs ?? true;
  const collectHaveShas = input.includeHaveShas ?? includeRefs;
  const maxRefs = input.maxRefs ?? 100;

  const refs: Array<{ name: string; sha: string; isHead: boolean }> = [];
  const haveSet = new Set<string>();
  let haveShasTruncated = false;
  if (repo.fingerprint.headSha) {
    haveSet.add(repo.fingerprint.headSha);
  }

  if (includeRefs || collectHaveShas) {
    const refRes = await runGit({
      cwd: repoPath,
      args: [
        "for-each-ref",
        "--sort=-committerdate",
        "--format=%(refname)%00%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end)",
        "refs/heads",
        "refs/gangway",
        "refs/remotes",
        "refs/tags",
      ],
      allowNonZeroExit: true,
      ...(signal ? { signal } : {}),
    });

    if (refRes.exitCode === 0 && refRes.stdout.length > 0) {
      const currentFullRef = repo.fingerprint.currentBranch
        ? `refs/heads/${repo.fingerprint.currentBranch}`
        : null;
      const defaultFullRef = repo.fingerprint.defaultBranch
        ? `refs/heads/${repo.fingerprint.defaultBranch}`
        : null;

      const parsed: Array<{ name: string; sha: string; isHead: boolean; priority: number }> = [];
      for (const line of refRes.stdout.split(/\r?\n/)) {
        if (!line) continue;
        const nulIdx = line.indexOf("\0");
        if (nulIdx <= 0) continue;
        const name = line.slice(0, nulIdx);
        const sha = line.slice(nulIdx + 1).trim();
        if (!/^[0-9a-f]{40,64}$/i.test(sha)) continue;
        const isHead =
          currentFullRef !== null
            ? name === currentFullRef
            : repo.fingerprint.headSha !== null && sha === repo.fingerprint.headSha;
        let priority = 5;
        if (name === currentFullRef) priority = 0;
        else if (name === defaultFullRef) priority = 1;
        else if (name.startsWith("refs/gangway/")) priority = 2;
        else if (name.startsWith("refs/heads/")) priority = 3;
        else if (name.startsWith("refs/remotes/")) priority = 4;
        parsed.push({ name, sha, isHead, priority });
      }

      parsed.sort((a, b) => a.priority - b.priority);
      if (includeRefs) {
        for (const item of parsed.slice(0, maxRefs)) {
          refs.push({ name: item.name, sha: item.sha, isHead: item.isHead });
        }
      }
      if (collectHaveShas) {
        for (const item of parsed) {
          if (haveSet.has(item.sha)) continue;
          if (haveSet.size >= maxRefs) {
            haveShasTruncated = true;
            break;
          }
          haveSet.add(item.sha);
        }
      }
    }
  }

  let estimatedCommitCount: number | undefined;
  let estimatedCommitBytes: number | undefined;
  let estimatedCommitApproximate: boolean | undefined;
  if (input.estimateWantRef) {
    const est = await estimateRefObjects(
      repoPath,
      input.estimateWantRef,
      input.estimateHaveShas ?? [],
      input.estimateShallowDepth,
      signal,
    );
    estimatedCommitCount = est.commitCount;
    estimatedCommitBytes = est.rawBytes;
    estimatedCommitApproximate = est.approximate;
  }

  return {
    repo,
    refs,
    haveShas: [...haveSet].slice(0, maxRefs),
    ...(haveShasTruncated ? { haveShasTruncated: true } : {}),
    ...(estimatedCommitCount !== undefined ? { estimatedCommitCount } : {}),
    ...(estimatedCommitBytes !== undefined ? { estimatedCommitBytes } : {}),
    ...(estimatedCommitApproximate !== undefined ? { estimatedCommitApproximate } : {}),
  };
}

export async function readDiff(
  input: {
    readonly repoPath: string;
    readonly target: "commits" | "working_tree" | "file";
    readonly sourceRef?: string;
    readonly baseShas?: readonly string[];
    readonly filePath?: string;
    readonly paths?: readonly string[];
    readonly statOnly?: boolean;
    readonly maxBytes?: number;
  },
  signal?: AbortSignal,
): Promise<{
  target: "commits" | "working_tree" | "file";
  aheadCount: number;
  behindCount: number;
  commits: Array<{ sha: string; subject: string; authorDateIso: string }>;
  patch: string | null;
  isBinary: boolean;
  truncated: boolean;
}> {
  const repoPath = path.resolve(input.repoPath);
  const maxBytes = input.maxBytes ?? 64_000;

  if (input.target === "commits") {
    const sourceRef = assertSafeRefArg(input.sourceRef ?? "HEAD", "sourceRef");
    const srcRes = await runGit({
      cwd: repoPath,
      args: ["rev-parse", "--verify", "--quiet", `${sourceRef}^{commit}`],
      allowNonZeroExit: true,
      ...(signal ? { signal } : {}),
    });
    if (srcRes.exitCode !== 0) {
      return {
        target: "commits",
        aheadCount: 0,
        behindCount: 0,
        commits: [],
        patch: null,
        isBinary: false,
        truncated: false,
      };
    }
    const sourceSha = srcRes.stdout.trim();
    const validBases = input.baseShas
      ? await filterExistingCommitShas(repoPath, input.baseShas, signal)
      : [];

    const aheadStdin = [sourceSha, ...validBases.map((sha) => `^${sha}`)].join("\n") + "\n";
    const aheadCountRes = await runGit({
      cwd: repoPath,
      args: ["rev-list", "--count", "--stdin"],
      stdin: aheadStdin,
      ...(signal ? { signal } : {}),
    });
    const aheadCount = Number.parseInt(aheadCountRes.stdout.trim(), 10) || 0;

    let behindCount = 0;
    if (validBases.length > 0) {
      const behindStdin = [...validBases, `^${sourceSha}`].join("\n") + "\n";
      const behindCountRes = await runGit({
        cwd: repoPath,
        args: ["rev-list", "--count", "--stdin"],
        stdin: behindStdin,
        ...(signal ? { signal } : {}),
      });
      behindCount = Number.parseInt(behindCountRes.stdout.trim(), 10) || 0;
    }

    const commitShasRes = await runGit({
      cwd: repoPath,
      args: ["rev-list", "--max-count=200", "--stdin"],
      stdin: aheadStdin,
      ...(signal ? { signal } : {}),
    });
    const shas = commitShasRes.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => /^[0-9a-f]{40,64}$/i.test(s));

    const commits: Array<{ sha: string; subject: string; authorDateIso: string }> = [];
    if (shas.length > 0) {
      const logRes = await runGit({
        cwd: repoPath,
        args: ["log", "--no-walk=unsorted", "--stdin", "--format=%H%x00%s%x00%aI%x1e"],
        stdin: `${shas.join("\n")}\n`,
        ...(signal ? { signal } : {}),
      });
      for (const rec of logRes.stdout.split("\x1e")) {
        const cleaned = rec.replace(/^\r?\n+/, "");
        if (!cleaned) continue;
        const parts = cleaned.split("\0");
        const sha = parts[0]?.trim() ?? "";
        if (!/^[0-9a-f]{40,64}$/i.test(sha)) continue;
        commits.push({
          sha,
          subject: (parts[1] ?? "").slice(0, 512),
          authorDateIso: (parts[2] ?? "").trim().slice(0, 64),
        });
      }
    }

    return {
      target: "commits",
      aheadCount,
      behindCount,
      commits,
      patch: null,
      isBinary: false,
      truncated: aheadCount > commits.length,
    };
  }

  const headRes = await runGit({
    cwd: repoPath,
    args: ["rev-parse", "--verify", "--quiet", "HEAD"],
    allowNonZeroExit: true,
    ...(signal ? { signal } : {}),
  });
  const baseRef = headRes.exitCode === 0 ? headRes.stdout.trim() : EMPTY_TREE_SHA;

  if (input.target === "working_tree") {
    let filterPaths: string[] | null = null;
    let filterSet: Set<string> | null = null;
    if (input.paths !== undefined) {
      filterPaths = [];
      filterSet = new Set<string>();
      for (const rawFilter of input.paths) {
        const norm = normalizeRelativePosixPath(rawFilter);
        if (!norm.ok) continue;
        if (isSecretPath(norm.path) || isIgnoredPath(norm.path)) continue;
        if (!filterSet.has(norm.path)) {
          filterSet.add(norm.path);
          filterPaths.push(norm.path);
        }
      }
      if (filterPaths.length === 0) {
        return {
          target: "working_tree",
          aheadCount: 0,
          behindCount: 0,
          commits: [],
          patch: "",
          isBinary: false,
          truncated: false,
        };
      }
    }

    const namesArgs =
      filterPaths !== null
        ? ["diff", "--name-only", "-z", baseRef, "--", ...filterPaths.slice(0, 500)]
        : ["diff", "--name-only", "-z", baseRef, "--"];
    const namesRes = await runGit({
      cwd: repoPath,
      args: namesArgs,
      allowNonZeroExit: true,
      ...(signal ? { signal } : {}),
    });
    const safePaths: string[] = [];
    for (const rawPath of namesRes.stdout.split("\0")) {
      if (!rawPath) continue;
      const norm = normalizeRelativePosixPath(rawPath);
      if (!norm.ok) continue;
      if (isSecretPath(norm.path) || isIgnoredPath(norm.path)) continue;
      if (filterSet !== null && !filterSet.has(norm.path)) continue;
      safePaths.push(rawPath);
    }
    if (safePaths.length === 0) {
      return {
        target: "working_tree",
        aheadCount: 0,
        behindCount: 0,
        commits: [],
        patch: "",
        isBinary: false,
        truncated: false,
      };
    }

    const cappedPaths = safePaths.slice(0, 500);
    const pathsTruncated = safePaths.length > cappedPaths.length;
    const diffArgs = input.statOnly
      ? ["diff", "--no-ext-diff", "--no-textconv", "--stat", baseRef, "--", ...cappedPaths]
      : ["diff", "--no-ext-diff", "--no-textconv", baseRef, "--", ...cappedPaths];
    const res = await runGitBuffer({
      cwd: repoPath,
      args: diffArgs,
      stopCaptureAtBytes: maxBytes + 1,
      ...(signal ? { signal } : {}),
    });
    const isBinary = res.stdout.includes(0);
    if (isBinary) {
      return {
        target: "working_tree",
        aheadCount: 0,
        behindCount: 0,
        commits: [],
        patch: null,
        isBinary: true,
        truncated: false,
      };
    }
    const truncated = pathsTruncated || res.captureTruncated || res.stdout.length > maxBytes;
    const sliced = sliceUtf8Buffer(res.stdout, maxBytes);
    return {
      target: "working_tree",
      aheadCount: 0,
      behindCount: 0,
      commits: [],
      patch: sliced.toString("utf8"),
      isBinary: false,
      truncated,
    };
  }

  // target === "file"
  if (!input.filePath) {
    throw new GitExecError("GIT_INVALID_ARG", "filePath is required when target is 'file'.");
  }
  const normalized = normalizeRelativePosixPath(input.filePath);
  if (!normalized.ok) {
    throw new GitExecError("GIT_INVALID_ARG", `Invalid filePath: ${normalized.reason}`);
  }
  if (isSecretPath(normalized.path)) {
    throw new GitExecError("GIT_INVALID_ARG", `SECRET_BLOCKED: refusing to read diff of ${normalized.path}`);
  }

  const candidateAbs = path.join(repoPath, normalized.path);
  const { resolvedPath } = resolveContainedRealPath(repoPath, candidateAbs);
  const fileExists = existsSync(resolvedPath);
  if (fileExists && fileHasNulInHead(resolvedPath)) {
    return {
      target: "file",
      aheadCount: 0,
      behindCount: 0,
      commits: [],
      patch: null,
      isBinary: true,
      truncated: false,
    };
  }

  const diffArgs = input.statOnly
    ? ["diff", "--no-ext-diff", "--no-textconv", "--stat", baseRef, "--", normalized.path]
    : ["diff", "--no-ext-diff", "--no-textconv", baseRef, "--", normalized.path];

  let res = await runGitBuffer({
    cwd: repoPath,
    args: diffArgs,
    stopCaptureAtBytes: maxBytes + 1,
    ...(signal ? { signal } : {}),
  });

  if (res.stdout.length === 0 && fileExists) {
    const untrackedCheck = await runGit({
      cwd: repoPath,
      args: ["ls-files", "--others", "--exclude-standard", "-z", "--", normalized.path],
      allowNonZeroExit: true,
      ...(signal ? { signal } : {}),
    });
    if (untrackedCheck.stdout.split("\0").some((entry) => entry.length > 0)) {
      const noIndexArgs = input.statOnly
        ? ["diff", "--no-index", "--no-ext-diff", "--no-textconv", "--stat", "--", "/dev/null", normalized.path]
        : ["diff", "--no-index", "--no-ext-diff", "--no-textconv", "--", "/dev/null", normalized.path];
      res = await runGitBuffer({
        cwd: repoPath,
        args: noIndexArgs,
        allowNonZeroExit: true,
        stopCaptureAtBytes: maxBytes + 1,
        ...(signal ? { signal } : {}),
      });
    }
  }

  if (res.stdout.includes(0)) {
    return {
      target: "file",
      aheadCount: 0,
      behindCount: 0,
      commits: [],
      patch: null,
      isBinary: true,
      truncated: false,
    };
  }

  const rawText = res.stdout.toString("utf8");
  if (/^Binary files .+ and .+ differ$/m.test(rawText) || /^GIT binary patch$/m.test(rawText)) {
    return {
      target: "file",
      aheadCount: 0,
      behindCount: 0,
      commits: [],
      patch: null,
      isBinary: true,
      truncated: false,
    };
  }

  const truncated = res.captureTruncated || res.stdout.length > maxBytes;
  const sliced = sliceUtf8Buffer(res.stdout, maxBytes);
  return {
    target: "file",
    aheadCount: 0,
    behindCount: 0,
    commits: [],
    patch: sliced.toString("utf8"),
    isBinary: false,
    truncated,
  };
}
