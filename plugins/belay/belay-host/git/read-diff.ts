import type { DiffFileStatus, DiffFileSummary } from "../../belay-core/domain/index.ts";
import type {
  DiffBaseSpec,
  ReadDiffInput,
  ReadDiffResult,
  ReadTreeDiffInput,
} from "../../belay-core/ports/index.ts";
import { readRepoAnchors } from "../support/repo-state.ts";
import { matchesAnyGlob, normalizeRepoRelPath } from "../support/scope.ts";
import { readHeadSha, resolveMainRepositoryRoot } from "./inspect.ts";
import { assertValidGitRef, runGit } from "./run-git.ts";

/**
 * Bounded, hardened diff reads returning normalized `DiffFileSummary[]`.
 * Uses `run-git.ts` (`--no-ext-diff --no-textconv`) and `--` separators.
 */

const EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const DEFAULT_MAX_STAT_CHARS = 200_000;
const DEFAULT_MAX_PATCH_CHARS = 4_000_000;
const MAX_FILES = 100_000;

function clip(text: string, limit: number): { readonly text: string; readonly clipped: boolean } {
  if (text.length <= limit) return { text, clipped: false };
  return { text: text.slice(0, limit), clipped: true };
}

async function assertCommitExists(cwd: string, sha: string): Promise<string> {
  const safe = assertValidGitRef(sha);
  const res = await runGit({
    cwd,
    subcommand: "cat-file",
    args: ["-e", `${safe}^{commit}`],
    timeoutMs: 15_000,
    allowNonZeroExit: true,
  });
  if (res.exitCode !== 0) {
    throw new Error(`INVALID_BASE: ${sha} is not a commit`);
  }
  return safe;
}

async function resolveDiffBaseSha(
  cwd: string,
  base: DiffBaseSpec,
  hostDataDir: string,
  explicitBaseSha?: string | null,
): Promise<string> {
  if (typeof base === "object") {
    return assertCommitExists(cwd, base.sha);
  }
  if (base === "head") {
    const head = await readHeadSha(cwd);
    return head ?? EMPTY_TREE_SHA;
  }
  if (base === "run_base" && explicitBaseSha !== undefined && explicitBaseSha !== null) {
    return assertCommitExists(cwd, explicitBaseSha);
  }
  const anchors = readRepoAnchors(hostDataDir, cwd);
  const anchor = base === "run_base" ? anchors.baseSha : anchors.checkpointSha;
  if (anchor === undefined) {
    throw new Error(`DIFF_ANCHOR_MISSING: ${base} has no recorded commit`);
  }
  return assertCommitExists(cwd, anchor);
}

function buildPathspecArgs(scopes: readonly string[] | undefined): string[] {
  const cleaned = (scopes ?? [])
    .map((scope) => normalizeRepoRelPath(scope))
    .filter((scope) => scope.length > 0 && !scope.startsWith("..") && !scope.startsWith(":"));
  return cleaned.length === 0 ? ["--"] : ["--", ...cleaned];
}

function mapStatusCode(code: string): DiffFileStatus {
  const letter = code.charAt(0);
  if (letter === "A") return "added";
  if (letter === "D") return "deleted";
  if (letter === "R") return "renamed";
  if (letter === "C") return "copied";
  return "modified";
}

function parseNameStatusZ(
  raw: string,
): Map<string, { status: DiffFileStatus; renamedFrom?: string }> {
  const out = new Map<string, { status: DiffFileStatus; renamedFrom?: string }>();
  const tokens = raw.split("\0");
  let idx = 0;
  while (idx < tokens.length) {
    const code = tokens[idx] ?? "";
    idx += 1;
    if (code.length === 0) continue;
    const status = mapStatusCode(code);
    if (status === "renamed" || status === "copied") {
      const oldPath = normalizeRepoRelPath(tokens[idx] ?? "");
      const newPath = normalizeRepoRelPath(tokens[idx + 1] ?? "");
      idx += 2;
      if (newPath.length > 0) {
        out.set(newPath, {
          status,
          ...(oldPath.length > 0 ? { renamedFrom: oldPath } : {}),
        });
      }
    } else {
      const filePath = normalizeRepoRelPath(tokens[idx] ?? "");
      idx += 1;
      if (filePath.length > 0) {
        out.set(filePath, { status });
      }
    }
  }
  return out;
}

function parseNumStatZ(raw: string): Map<string, { additions: number; deletions: number }> {
  const out = new Map<string, { additions: number; deletions: number }>();
  const tokens = raw.split("\0");
  let idx = 0;
  while (idx < tokens.length) {
    const entry = tokens[idx] ?? "";
    idx += 1;
    if (entry.length === 0) continue;
    const firstTab = entry.indexOf("\t");
    if (firstTab === -1) continue;
    const secondTab = entry.indexOf("\t", firstTab + 1);
    if (secondTab === -1) continue;
    const addRaw = entry.slice(0, firstTab);
    const delRaw = entry.slice(firstTab + 1, secondTab);
    const tail = entry.slice(secondTab + 1);
    const additions = addRaw === "-" ? 0 : Number.parseInt(addRaw, 10) || 0;
    const deletions = delRaw === "-" ? 0 : Number.parseInt(delRaw, 10) || 0;

    if (tail.length === 0) {
      // Rename/copy format in `--numstat -z`: `<add>\t<del>\t\0<old>\0<new>\0`
      idx += 1;
      const newPath = normalizeRepoRelPath(tokens[idx] ?? "");
      idx += 1;
      if (newPath.length > 0) {
        out.set(newPath, { additions, deletions });
      }
    } else {
      const filePath = normalizeRepoRelPath(tail);
      if (filePath.length > 0) {
        out.set(filePath, { additions, deletions });
      }
    }
  }
  return out;
}

function buildFileSummaries(
  statusRaw: string,
  numStatRaw: string,
  untrackedPaths: readonly string[],
): DiffFileSummary[] {
  const statusMap = parseNameStatusZ(statusRaw);
  const numMap = parseNumStatZ(numStatRaw);
  const byPath = new Map<string, DiffFileSummary>();

  for (const [filePath, info] of statusMap.entries()) {
    const counts = numMap.get(filePath);
    byPath.set(filePath, {
      path: filePath,
      status: info.status,
      additions: counts?.additions ?? 0,
      deletions: counts?.deletions ?? 0,
      ...(info.renamedFrom !== undefined ? { renamedFrom: info.renamedFrom } : {}),
    });
  }
  for (const [filePath, counts] of numMap.entries()) {
    if (byPath.has(filePath)) continue;
    byPath.set(filePath, {
      path: filePath,
      status: "modified",
      additions: counts.additions,
      deletions: counts.deletions,
    });
  }
  for (const filePath of untrackedPaths) {
    if (byPath.has(filePath)) continue;
    byPath.set(filePath, {
      path: filePath,
      status: "untracked",
      additions: 0,
      deletions: 0,
    });
  }

  return [...byPath.values()].sort((a, b) => {
    if (a.path < b.path) return -1;
    if (a.path > b.path) return 1;
    return 0;
  });
}

export async function readDiff(input: ReadDiffInput): Promise<ReadDiffResult> {
  const main = await resolveMainRepositoryRoot(input.repoPath);
  const hostDataDir = input.hostDataDir ?? main.belayDataDir;
  const baseSha = await resolveDiffBaseSha(main.repoRoot, input.base, hostDataDir, input.baseSha);
  const pathspec = buildPathspecArgs(input.scopes);
  const mode = input.mode ?? "inline";
  const maxStatChars = input.maxStatChars ?? DEFAULT_MAX_STAT_CHARS;
  const maxPatchChars = input.maxPatchChars ?? DEFAULT_MAX_PATCH_CHARS;

  const baseDiffFlags =
    mode === "indexed" ? ["--cached", "--find-renames", baseSha] : ["--find-renames", baseSha];

  const [statRes, statusRes, numStatRes, untrackedRes] = await Promise.all([
    runGit({
      cwd: main.repoRoot,
      subcommand: "diff",
      args: ["--stat", ...baseDiffFlags, ...pathspec],
      timeoutMs: 120_000,
    }),
    runGit({
      cwd: main.repoRoot,
      subcommand: "diff",
      args: ["--name-status", "-z", ...baseDiffFlags, ...pathspec],
      timeoutMs: 120_000,
    }),
    runGit({
      cwd: main.repoRoot,
      subcommand: "diff",
      args: ["--numstat", "-z", ...baseDiffFlags, ...pathspec],
      timeoutMs: 120_000,
    }),
    mode === "indexed"
      ? Promise.resolve({ exitCode: 0, stdout: "", stderr: "" })
      : runGit({
          cwd: main.repoRoot,
          subcommand: "ls-files",
          args: ["-z", "--others", "--exclude-standard", ...pathspec],
          timeoutMs: 60_000,
          allowNonZeroExit: true,
        }),
  ]);

  const scopes = (input.scopes ?? []).map((s) => s.trim()).filter((s) => s.length > 0);
  const untrackedPaths: string[] = [];
  if (untrackedRes.exitCode === 0) {
    for (const raw of untrackedRes.stdout.split("\0")) {
      if (raw.length === 0) continue;
      const rel = normalizeRepoRelPath(raw);
      if (rel.length === 0 || rel.startsWith("..")) continue;
      if (scopes.length > 0 && !matchesAnyGlob(rel, scopes)) continue;
      untrackedPaths.push(rel);
    }
  }

  const allSummaries = buildFileSummaries(statusRes.stdout, numStatRes.stdout, untrackedPaths);
  const limitedSummaries = allSummaries.slice(0, MAX_FILES);
  const statClip = clip(statRes.stdout, maxStatChars);

  let patch = "";
  let patchClipped = false;
  if (mode !== "stat") {
    const patchRes = await runGit({
      cwd: main.repoRoot,
      subcommand: "diff",
      args: [...baseDiffFlags, ...pathspec],
      timeoutMs: 180_000,
    });
    const clipped = clip(patchRes.stdout, maxPatchChars);
    patch = clipped.text;
    patchClipped = clipped.clipped;
  }

  return {
    stat: statClip.text,
    patch,
    filesChanged: limitedSummaries.map((entry) => entry.path),
    fileSummaries: limitedSummaries,
    truncated: statClip.clipped || patchClipped || allSummaries.length > MAX_FILES,
  };
}

/** Pure diff between two immutable tree or commit SHAs. */
export async function readTreeDiff(input: ReadTreeDiffInput): Promise<ReadDiffResult> {
  const main = await resolveMainRepositoryRoot(input.repoPath);
  const fromRef = assertValidGitRef(input.fromTreeSha);
  const toRef = assertValidGitRef(input.toTreeSha);
  const maxStatChars = input.maxStatChars ?? DEFAULT_MAX_STAT_CHARS;
  const maxPatchChars = input.maxPatchChars ?? DEFAULT_MAX_PATCH_CHARS;

  const [statRes, statusRes, numStatRes, patchRes] = await Promise.all([
    runGit({
      cwd: main.repoRoot,
      subcommand: "diff",
      args: ["--stat", "--find-renames", fromRef, toRef, "--"],
      timeoutMs: 120_000,
    }),
    runGit({
      cwd: main.repoRoot,
      subcommand: "diff",
      args: ["--name-status", "-z", "--find-renames", fromRef, toRef, "--"],
      timeoutMs: 120_000,
    }),
    runGit({
      cwd: main.repoRoot,
      subcommand: "diff",
      args: ["--numstat", "-z", "--find-renames", fromRef, toRef, "--"],
      timeoutMs: 120_000,
    }),
    runGit({
      cwd: main.repoRoot,
      subcommand: "diff",
      args: ["--find-renames", fromRef, toRef, "--"],
      timeoutMs: 180_000,
    }),
  ]);

  const allSummaries = buildFileSummaries(statusRes.stdout, numStatRes.stdout, []);
  const limitedSummaries = allSummaries.slice(0, MAX_FILES);
  const statClip = clip(statRes.stdout, maxStatChars);
  const patchClip = clip(patchRes.stdout, maxPatchChars);

  return {
    stat: statClip.text,
    patch: patchClip.text,
    filesChanged: limitedSummaries.map((entry) => entry.path),
    fileSummaries: limitedSummaries,
    truncated: statClip.clipped || patchClip.clipped || allSummaries.length > MAX_FILES,
  };
}
