import {
  chmodSync,
  existsSync,
  lstatSync,
  realpathSync,
} from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import {
  DEFAULT_MAX_FILE_MB,
  isAlreadyCompressedPath,
  isIgnoredPath,
  isSecretPath,
  MIB,
  normalizeRelativePosixPath,
  PATCH_RATIO_THRESHOLD,
} from "../shared/policy-rules.ts";
import { sha256Hex } from "../shared/runtime-utils.ts";
import type { SupportedEncoding, WorkingFileStatus } from "../shared/types.ts";
import {
  assertSafeId,
  assertSafeRefArg,
  BINARY_PROBE_BYTES,
  fileHasNulInHead,
  GitExecError,
  isInsideDirectory,
  isRealPathWithinAllowedRoots,
  makeTempSuffix,
  resolveContainedRealPath,
  runGit,
  runGitBatchBlobs,
  runGitBuffer,
  withRepoMutex,
} from "./git-exec.ts";
import {
  assembleVerifiedArtifact,
  atomicWriteFile,
  ensureTransfersDir,
  getSourceArtifactPath,
  sha256FileHex,
} from "./transfer-store.ts";

const FRAME_MAGIC = Buffer.from("GWD1", "ascii");
const MAX_DECOMPRESSED_BYTES = 128 * 1024 * 1024;

type ZlibWithZstd = typeof zlib & {
  zstdCompressSync?: (input: Buffer) => Buffer;
  zstdDecompressSync?: (input: Buffer, options?: { maxOutputLength?: number }) => Buffer;
};

interface DeltaFrameEntryHeader {
  path: string;
  status: WorkingFileStatus;
  mode: string;
  kind: "full" | "patch" | "delete";
  byteLength: number;
  sha256: string | null;
  baseBlobOid?: string | null;
}

interface DeltaFrameHeader {
  version: 1;
  entries: DeltaFrameEntryHeader[];
}

export function detectSupportedEncodings(): SupportedEncoding[] {
  const encodings: SupportedEncoding[] = [];
  const z = zlib as ZlibWithZstd;
  if (typeof z.zstdCompressSync === "function" && typeof z.zstdDecompressSync === "function") {
    try {
      const sample = Buffer.from("gangway-zstd-probe");
      const compressed = z.zstdCompressSync(sample);
      const restored = z.zstdDecompressSync(compressed);
      if (sample.equals(restored)) {
        encodings.push("zstd");
      }
    } catch {
      /* fall through to gzip/identity */
    }
  }
  if (typeof zlib.gzipSync === "function" && typeof zlib.gunzipSync === "function") {
    encodings.push("gzip");
  }
  encodings.push("identity");
  return encodings;
}

function negotiateEncoding(preferred: SupportedEncoding | undefined): SupportedEncoding {
  const supported = detectSupportedEncodings();
  if (preferred && supported.includes(preferred)) {
    return preferred;
  }
  return supported[0] ?? "identity";
}

function compressBuffer(input: Buffer, encoding: SupportedEncoding): Buffer {
  const z = zlib as ZlibWithZstd;
  if (encoding === "zstd" && typeof z.zstdCompressSync === "function") {
    return z.zstdCompressSync(input);
  }
  if (encoding === "gzip") {
    return zlib.gzipSync(input);
  }
  return input;
}

function decompressBuffer(input: Buffer, encoding: SupportedEncoding): Buffer {
  const z = zlib as ZlibWithZstd;
  if (encoding === "zstd") {
    if (typeof z.zstdDecompressSync !== "function") {
      throw new GitExecError("GIT_FAILED", "zstd decompression is not supported on this host.");
    }
    return z.zstdDecompressSync(input, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
  }
  if (encoding === "gzip") {
    return zlib.gunzipSync(input, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
  }
  if (input.length > MAX_DECOMPRESSED_BYTES) {
    throw new GitExecError("GIT_FAILED", "Delta frame exceeds max decompressed size limit.");
  }
  return input;
}

function encodeDeltaFrame(entries: DeltaFrameEntryHeader[], payloads: Buffer[]): Buffer {
  const headerBuf = Buffer.from(
    JSON.stringify({ version: 1, entries } satisfies DeltaFrameHeader),
    "utf8",
  );
  const lengthBuf = Buffer.allocUnsafe(4);
  lengthBuf.writeUInt32BE(headerBuf.length, 0);
  return Buffer.concat([FRAME_MAGIC, lengthBuf, headerBuf, ...payloads]);
}

function decodeDeltaFrame(raw: Buffer): {
  header: DeltaFrameHeader;
  payloads: Buffer[];
} {
  if (raw.length < 8 || !raw.subarray(0, 4).equals(FRAME_MAGIC)) {
    throw new GitExecError("GIT_FAILED", "Invalid delta frame header magic.");
  }
  const headerLen = raw.readUInt32BE(4);
  if (8 + headerLen > raw.length) {
    throw new GitExecError("GIT_FAILED", "Truncated delta frame header.");
  }
  const header = JSON.parse(raw.subarray(8, 8 + headerLen).toString("utf8")) as DeltaFrameHeader;
  if (!header || header.version !== 1 || !Array.isArray(header.entries)) {
    throw new GitExecError("GIT_FAILED", "Unsupported delta frame version.");
  }
  let cursor = 8 + headerLen;
  const payloads: Buffer[] = [];
  for (const entry of header.entries) {
    if (
      typeof entry.byteLength !== "number" ||
      entry.byteLength < 0 ||
      cursor + entry.byteLength > raw.length
    ) {
      throw new GitExecError("GIT_FAILED", `Corrupt delta frame payload for ${entry.path}.`);
    }
    payloads.push(raw.subarray(cursor, cursor + entry.byteLength));
    cursor += entry.byteLength;
  }
  if (cursor !== raw.length) {
    throw new GitExecError("GIT_FAILED", "Delta frame has unexpected trailing bytes.");
  }
  return { header, payloads };
}

interface ParsedStatusEntry {
  readonly rawPath: string;
  readonly rawOriginalPath?: string;
  readonly status: WorkingFileStatus;
  readonly isUntracked: boolean;
}

function parsePorcelainStatusEntries(porcelainZ: string): ParsedStatusEntry[] {
  const out: ParsedStatusEntry[] = [];
  const tokens = porcelainZ.split("\0");
  let i = 0;
  while (i < tokens.length) {
    const record = tokens[i] ?? "";
    i += 1;
    if (record.length < 4) continue;
    const x = record[0]!;
    const y = record[1]!;
    const rawPath = record.slice(3);

    if (x === "?" && y === "?") {
      out.push({ rawPath, status: "A", isUntracked: true });
      continue;
    }
    if (x === "R" || y === "R") {
      const rawOriginalPath = tokens[i] ?? "";
      i += 1;
      out.push({ rawPath, rawOriginalPath, status: "R", isUntracked: false });
      continue;
    }
    if (x === "C" || y === "C") {
      const rawOriginalPath = tokens[i] ?? "";
      i += 1;
      out.push({ rawPath, rawOriginalPath, status: "A", isUntracked: false });
      continue;
    }
    if (y === "D" || x === "D") {
      out.push({ rawPath, status: "D", isUntracked: false });
      continue;
    }
    if (x === "A" || y === "A") {
      out.push({ rawPath, status: "A", isUntracked: false });
      continue;
    }
    out.push({ rawPath, status: "M", isUntracked: false });
  }
  return out;
}

interface IndexEntryInfo {
  readonly mode: string;
  readonly blobOid: string;
}

async function readIndexMap(
  repoPath: string,
  paths?: readonly string[],
  signal?: AbortSignal,
): Promise<Map<string, IndexEntryInfo>> {
  const args = paths && paths.length > 0 ? ["ls-files", "-s", "-z", "--", ...paths] : ["ls-files", "-s", "-z"];
  const res = await runGit({
    cwd: repoPath,
    args,
    allowNonZeroExit: true,
    ...(signal ? { signal } : {}),
  });
  const map = new Map<string, IndexEntryInfo>();
  if (res.exitCode !== 0 || !res.stdout) return map;
  for (const rec of res.stdout.split("\0")) {
    if (!rec) continue;
    const tabIdx = rec.indexOf("\t");
    if (tabIdx <= 0) continue;
    const meta = rec.slice(0, tabIdx).trim().split(/\s+/);
    const mode = meta[0] ?? "";
    const blobOid = meta[1] ?? "";
    const stage = meta[2] ?? "0";
    if (stage !== "0" && map.has(rec.slice(tabIdx + 1).normalize("NFC"))) continue;
    const norm = normalizeRelativePosixPath(rec.slice(tabIdx + 1));
    if (norm.ok && blobOid) {
      map.set(norm.path, { mode, blobOid });
    }
  }
  return map;
}

async function detectLfsPaths(
  repoPath: string,
  rawPaths: readonly string[],
  signal?: AbortSignal,
): Promise<Set<string>> {
  const lfsSet = new Set<string>();
  if (rawPaths.length === 0) return lfsSet;
  const res = await runGit({
    cwd: repoPath,
    args: ["check-attr", "--stdin", "-z", "filter"],
    stdin: `${rawPaths.join("\0")}\0`,
    allowNonZeroExit: true,
    ...(signal ? { signal } : {}),
  });
  if (res.exitCode !== 0 || !res.stdout) return lfsSet;
  const parts = res.stdout.split("\0");
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const filePath = parts[i] ?? "";
    const value = parts[i + 2] ?? "";
    if (value === "lfs") {
      const norm = normalizeRelativePosixPath(filePath);
      if (norm.ok) lfsSet.add(norm.path);
    }
  }
  return lfsSet;
}

interface ManifestEntryOutput {
  relativePathNfc: string;
  status: WorkingFileStatus;
  mode: string;
  sizeBytes: number;
  baseBlobOid: string | null;
  sha256: string | null;
  isBinary: boolean;
  isUntracked: boolean;
  isSubmodule: boolean;
  isLfs: boolean;
  originalPathNfc?: string;
}

async function probeTargetTreeEntries(input: {
  readonly repoPath: string;
  readonly baseRef: string;
  readonly probePaths: readonly string[];
  readonly maxFiles: number;
  readonly signal?: AbortSignal;
}): Promise<{ entries: ManifestEntryOutput[]; truncated: boolean }> {
  const safeBaseRef = assertSafeRefArg(input.baseRef, "baseRef");
  const checkRes = await runGit({
    cwd: input.repoPath,
    args: ["rev-parse", "--verify", "--quiet", `${safeBaseRef}^{commit}`],
    allowNonZeroExit: true,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (checkRes.exitCode !== 0) {
    return { entries: [], truncated: false };
  }

  const wanted = new Set<string>();
  for (const p of input.probePaths) {
    const norm = normalizeRelativePosixPath(p);
    if (norm.ok) wanted.add(norm.path);
  }
  if (wanted.size === 0) {
    return { entries: [], truncated: false };
  }

  const treeRes = await runGit({
    cwd: input.repoPath,
    args: ["ls-tree", "-r", "-l", "-z", safeBaseRef],
    allowNonZeroExit: true,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (treeRes.exitCode !== 0 || !treeRes.stdout) {
    return { entries: [], truncated: false };
  }

  const matched: Array<{
    relNfc: string;
    mode: string;
    type: string;
    oid: string;
    sizeBytes: number;
  }> = [];
  let truncated = false;
  for (const rec of treeRes.stdout.split("\0")) {
    if (!rec) continue;
    const tabIdx = rec.indexOf("\t");
    if (tabIdx <= 0) continue;
    const norm = normalizeRelativePosixPath(rec.slice(tabIdx + 1));
    if (!norm.ok || !wanted.has(norm.path)) continue;
    const meta = rec.slice(0, tabIdx).trim().split(/\s+/);
    const mode = meta[0] ?? "100644";
    const type = meta[1] ?? "blob";
    const oid = meta[2] ?? "";
    const sizeBytes = Number.parseInt(meta[3] ?? "0", 10) || 0;
    if (matched.length >= input.maxFiles) {
      truncated = true;
      break;
    }
    matched.push({ relNfc: norm.path, mode, type, oid, sizeBytes });
  }

  const lfsSet = await detectLfsPaths(
    input.repoPath,
    matched.map((m) => m.relNfc),
    input.signal,
  );

  const blobItems = matched.filter(
    (item) => item.mode !== "160000" && item.type === "blob" && item.mode !== "120000" && item.oid,
  );
  const totalBlobBytes = blobItems.reduce((sum, item) => sum + item.sizeBytes + 128, 0);
  const blobMap = await runGitBatchBlobs(
    input.repoPath,
    blobItems.map((item) => item.oid),
    {
      maxBufferBytes: Math.max(32 * 1024 * 1024, Math.min(256 * 1024 * 1024, totalBlobBytes + 1024 * 1024)),
      signal: input.signal,
    },
  );

  const entries: ManifestEntryOutput[] = [];
  for (const item of matched) {
    if (item.mode === "160000") {
      entries.push({
        relativePathNfc: item.relNfc,
        status: "M",
        mode: item.mode,
        sizeBytes: 0,
        baseBlobOid: item.oid || null,
        sha256: null,
        isBinary: false,
        isUntracked: false,
        isSubmodule: true,
        isLfs: false,
      });
      continue;
    }
    if (item.type !== "blob" || item.mode === "120000" || !item.oid) {
      continue;
    }
    const blobBuf = blobMap.get(item.oid.toLowerCase());
    if (!blobBuf) continue;
    entries.push({
      relativePathNfc: item.relNfc,
      status: "M",
      mode: item.mode === "100755" ? "100755" : "100644",
      sizeBytes: blobBuf.byteLength,
      baseBlobOid: item.oid,
      sha256: sha256Hex(blobBuf),
      isBinary: blobBuf.subarray(0, BINARY_PROBE_BYTES).includes(0),
      isUntracked: false,
      isSubmodule: false,
      isLfs: lfsSet.has(item.relNfc),
    });
  }

  return { entries, truncated };
}

export async function collectFileManifest(
  input: {
    readonly repoPath: string;
    readonly mode?: "working_tree" | "code_only_snapshot";
    readonly baseRef?: string;
    readonly probePaths?: readonly string[];
    readonly paths?: readonly string[];
    readonly extraIgnoreGlobs?: readonly string[];
    readonly includeUntracked?: boolean;
    readonly maxFiles?: number;
  },
  signal?: AbortSignal,
) {
  const repoPath = path.resolve(input.repoPath);
  const realRepoRoot = realpathSync(repoPath);
  const includeUntracked = input.includeUntracked ?? true;
  const extraIgnoreGlobs = input.extraIgnoreGlobs ?? [];
  const maxFiles = input.maxFiles ?? 2000;
  const mode = input.mode ?? "working_tree";

  const headRes = await runGit({
    cwd: repoPath,
    args: ["rev-parse", "--verify", "--quiet", "HEAD"],
    allowNonZeroExit: true,
    ...(signal ? { signal } : {}),
  });
  const headSha = headRes.exitCode === 0 ? headRes.stdout.trim() || null : null;

  // Target baseline probe mode: compare against `baseRef` tree object (for isolated_worktree)
  // or directly hash existing files on target disk (for direct_worktree / staging_patch).
  if (input.probePaths !== undefined) {
    if (input.baseRef) {
      const treeProbe = await probeTargetTreeEntries({
        repoPath,
        baseRef: input.baseRef,
        probePaths: input.probePaths,
        maxFiles,
        signal,
      });
      return {
        repoPath,
        headSha,
        entries: treeProbe.entries,
        skippedSecretCount: 0,
        skippedIgnoredCount: 0,
        skippedSubmoduleCount: 0,
        truncated: treeProbe.truncated,
      };
    }

    const indexMap = await readIndexMap(repoPath, undefined, signal);
    const seen = new Set<string>();
    const rawList: string[] = [];
    for (const raw of input.probePaths) {
      const norm = normalizeRelativePosixPath(raw);
      if (!norm.ok || seen.has(norm.path)) continue;
      seen.add(norm.path);
      rawList.push(norm.path);
    }
    const lfsSet = await detectLfsPaths(repoPath, rawList, signal);
    const entries: ManifestEntryOutput[] = [];
    let truncated = false;
    let skippedSubmoduleCount = 0;

    for (const relNfc of rawList) {
      if (entries.length >= maxFiles) {
        truncated = true;
        break;
      }
      const indexInfo = indexMap.get(relNfc);
      if (indexInfo?.mode === "160000") {
        skippedSubmoduleCount += 1;
        continue;
      }
      const candidateAbs = path.join(realRepoRoot, relNfc);
      let resolvedReal: string;
      try {
        resolvedReal = resolveContainedRealPath(realRepoRoot, candidateAbs).resolvedPath;
      } catch {
        continue;
      }
      let stat;
      try {
        stat = lstatSync(resolvedReal);
      } catch {
        continue;
      }
      if (!stat.isFile()) continue;
      const digest = await sha256FileHex(resolvedReal);
      const fileMode =
        (stat.mode & 0o111) !== 0 ? "100755" : indexInfo?.mode === "100755" ? "100755" : "100644";
      entries.push({
        relativePathNfc: relNfc,
        status: indexInfo ? "M" : "A",
        mode: fileMode,
        sizeBytes: stat.size,
        baseBlobOid: indexInfo?.blobOid ?? null,
        sha256: digest,
        isBinary: fileHasNulInHead(resolvedReal),
        isUntracked: !indexInfo,
        isSubmodule: false,
        isLfs: lfsSet.has(relNfc),
      });
    }

    return {
      repoPath,
      headSha,
      entries,
      skippedSecretCount: 0,
      skippedIgnoredCount: 0,
      skippedSubmoduleCount,
      truncated,
    };
  }

  let pathFilter: Set<string> | null = null;
  if (input.paths && input.paths.length > 0) {
    pathFilter = new Set();
    for (const p of input.paths) {
      const norm = normalizeRelativePosixPath(p);
      if (norm.ok) pathFilter.add(norm.path);
    }
  }

  const indexMap = await readIndexMap(repoPath, undefined, signal);
  let rawEntries: ParsedStatusEntry[];
  if (mode === "code_only_snapshot") {
    const lsArgs = includeUntracked
      ? ["ls-files", "-co", "--exclude-standard", "-z"]
      : ["ls-files", "-c", "-z"];
    const lsRes = await runGit({
      cwd: repoPath,
      args: lsArgs,
      allowNonZeroExit: true,
      ...(signal ? { signal } : {}),
    });
    const seenRaw = new Set<string>();
    rawEntries = [];
    for (const rawPath of lsRes.stdout.split("\0")) {
      if (!rawPath || seenRaw.has(rawPath)) continue;
      seenRaw.add(rawPath);
      const norm = normalizeRelativePosixPath(rawPath);
      const isUntracked = norm.ok ? !indexMap.has(norm.path) : true;
      rawEntries.push({ rawPath, status: "A", isUntracked });
    }
  } else {
    const statusRes = await runGit({
      cwd: repoPath,
      args: ["status", "--porcelain=v1", "-z", includeUntracked ? "-uall" : "-uno"],
      allowNonZeroExit: true,
      ...(signal ? { signal } : {}),
    });
    rawEntries = parsePorcelainStatusEntries(statusRes.stdout);
  }

  const candidateRawPaths = rawEntries.map((e) => e.rawPath);
  const lfsSet = await detectLfsPaths(repoPath, candidateRawPaths, signal);

  let skippedSecretCount = 0;
  let skippedIgnoredCount = 0;
  let skippedSubmoduleCount = 0;
  let truncated = false;

  const entries: ManifestEntryOutput[] = [];

  for (const item of rawEntries) {
    const norm = normalizeRelativePosixPath(item.rawPath);
    if (!norm.ok) {
      skippedIgnoredCount += 1;
      continue;
    }
    const relNfc = norm.path;
    const origNorm = item.rawOriginalPath
      ? normalizeRelativePosixPath(item.rawOriginalPath)
      : null;
    const origNfc = origNorm?.ok ? origNorm.path : undefined;

    if (pathFilter && !pathFilter.has(relNfc) && !(origNfc && pathFilter.has(origNfc))) {
      continue;
    }
    if (isIgnoredPath(relNfc, extraIgnoreGlobs)) {
      skippedIgnoredCount += 1;
      continue;
    }
    if (isSecretPath(relNfc) || (origNfc && isSecretPath(origNfc))) {
      skippedSecretCount += 1;
      continue;
    }

    const indexInfo = indexMap.get(relNfc);
    if (indexInfo?.mode === "160000") {
      skippedSubmoduleCount += 1;
      continue;
    }

    if (item.status === "D") {
      if (entries.length >= maxFiles) {
        truncated = true;
        break;
      }
      entries.push({
        relativePathNfc: relNfc,
        status: "D",
        mode: indexInfo?.mode || "100644",
        sizeBytes: 0,
        baseBlobOid: indexInfo?.blobOid ?? null,
        sha256: null,
        isBinary: false,
        isUntracked: false,
        isSubmodule: false,
        isLfs: lfsSet.has(relNfc),
      });
      continue;
    }

    // Use raw path on disk to work accurately on both NFD macOS and NFC Linux.
    const candidateAbs = path.join(realRepoRoot, item.rawPath);
    let resolvedReal: string;
    try {
      const checked = resolveContainedRealPath(realRepoRoot, candidateAbs);
      resolvedReal = checked.resolvedPath;
    } catch {
      skippedIgnoredCount += 1;
      continue;
    }

    let stat;
    try {
      stat = lstatSync(resolvedReal);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) {
      try {
        const targetReal = realpathSync(resolvedReal);
        if (!isInsideDirectory(realRepoRoot, targetReal)) {
          skippedIgnoredCount += 1;
          continue;
        }
      } catch {
        skippedIgnoredCount += 1;
        continue;
      }
      // Skip symlinks from regular file delta manifests.
      skippedIgnoredCount += 1;
      continue;
    }
    if (stat.isDirectory()) {
      if (existsSync(path.join(resolvedReal, ".git"))) {
        skippedSubmoduleCount += 1;
      } else {
        skippedIgnoredCount += 1;
      }
      continue;
    }
    if (!stat.isFile()) continue;

    if (entries.length >= maxFiles) {
      truncated = true;
      break;
    }

    const digest = await sha256FileHex(resolvedReal);
    const mode = (stat.mode & 0o111) !== 0 ? "100755" : indexInfo?.mode === "100755" ? "100755" : "100644";
    entries.push({
      relativePathNfc: relNfc,
      status: item.status,
      mode,
      sizeBytes: stat.size,
      baseBlobOid: indexInfo?.blobOid ?? null,
      sha256: digest,
      isBinary: fileHasNulInHead(resolvedReal),
      isUntracked: item.isUntracked,
      isSubmodule: false,
      isLfs: lfsSet.has(relNfc),
      ...(origNfc ? { originalPathNfc: origNfc } : {}),
    });
  }

  return {
    repoPath,
    headSha,
    entries,
    skippedSecretCount,
    skippedIgnoredCount,
    skippedSubmoduleCount,
    truncated,
  };
}

function isGitDirPath(relPath: string): boolean {
  return relPath.split("/").some((seg) => seg.toLowerCase() === ".git");
}

export async function packFileDelta(
  dataDir: string,
  input: {
    readonly jobId: string;
    readonly repoPath: string;
    readonly paths: readonly string[];
    readonly knownTargetBaseOids?: Readonly<Record<string, string>>;
    readonly preferredEncoding?: SupportedEncoding;
    readonly maxFileBytes?: number;
  },
  signal?: AbortSignal,
) {
  const jobId = assertSafeId(input.jobId, "jobId");
  const repoPath = path.resolve(input.repoPath);
  const realRepoRoot = realpathSync(repoPath);
  const maxFileBytes = input.maxFileBytes ?? DEFAULT_MAX_FILE_MB * MIB;
  const encoding = negotiateEncoding(input.preferredEncoding);

  const normalizedPaths: string[] = [];
  const seen = new Set<string>();
  const skippedSecretPaths: string[] = [];

  for (const raw of input.paths) {
    const norm = normalizeRelativePosixPath(raw);
    if (!norm.ok) {
      throw new GitExecError("GIT_INVALID_ARG", `Invalid delta path "${raw}": ${norm.reason}`);
    }
    if (isGitDirPath(norm.path)) {
      throw new GitExecError(
        "GIT_INVALID_ARG",
        `GIT_DIR_BLOCKED: refusing to pack .git path ${norm.path}.`,
      );
    }
    if (seen.has(norm.path)) continue;
    seen.add(norm.path);
    if (isSecretPath(norm.path)) {
      skippedSecretPaths.push(norm.path);
      continue;
    }
    normalizedPaths.push(norm.path);
  }

  const indexMap = normalizedPaths.length > 0
    ? await readIndexMap(repoPath, normalizedPaths, signal)
    : new Map<string, IndexEntryInfo>();

  const frameEntries: DeltaFrameEntryHeader[] = [];
  const payloads: Buffer[] = [];
  let totalRawBytes = 0;
  let patchCount = 0;

  for (const relPath of normalizedPaths) {
    const indexInfo = indexMap.get(relPath);
    if (indexInfo?.mode === "160000") {
      continue;
    }

    const candidateAbs = path.join(realRepoRoot, relPath);
    const { resolvedPath } = resolveContainedRealPath(realRepoRoot, candidateAbs);

    let stat;
    try {
      stat = lstatSync(resolvedPath);
    } catch {
      // Missing on disk => deletion entry
      frameEntries.push({
        path: relPath,
        status: "D",
        mode: indexInfo?.mode || "100644",
        kind: "delete",
        byteLength: 0,
        sha256: null,
        baseBlobOid: indexInfo?.blobOid ?? null,
      });
      continue;
    }

    if (stat.isSymbolicLink()) {
      throw new GitExecError(
        "GIT_INVALID_ARG",
        `SYMLINK_BLOCKED: refusing to pack symlink ${relPath}.`,
      );
    }
    if (!stat.isFile()) {
      continue;
    }
    if (stat.size > maxFileBytes) {
      throw new GitExecError(
        "GIT_FAILED",
        `SIZE_GUARD: ${relPath} (${stat.size} B) exceeds maxFileBytes (${maxFileBytes} B).`,
      );
    }

    const fullBuf = await fs.readFile(resolvedPath);
    const fullSha = sha256Hex(fullBuf);
    const isBinary = fullBuf.subarray(0, BINARY_PROBE_BYTES).includes(0);
    const mode = (stat.mode & 0o111) !== 0 ? "100755" : "100644";
    totalRawBytes += fullBuf.length;

    const knownBaseOid = input.knownTargetBaseOids?.[relPath]?.toLowerCase();
    // Paths containing `"` or `\` are C-quoted by `git diff`; fall back to full content cleanly.
    const requiresGitQuote = /["\\]/.test(relPath);
    const canTryPatch =
      !isBinary &&
      !requiresGitQuote &&
      indexInfo !== undefined &&
      knownBaseOid !== undefined &&
      knownBaseOid === indexInfo.blobOid.toLowerCase();

    let chosenPatch: Buffer | null = null;
    if (canTryPatch) {
      const diffRes = await runGitBuffer({
        cwd: repoPath,
        args: ["diff", "--no-ext-diff", "--no-textconv", "--", relPath],
        allowNonZeroExit: true,
        ...(signal ? { signal } : {}),
      });
      if (diffRes.exitCode === 0 && diffRes.stdout.length > 0 && !diffRes.stdout.includes(0)) {
        const compressedPatchSize = compressBuffer(diffRes.stdout, encoding).length;
        const compressedFullSize = compressBuffer(fullBuf, encoding).length;
        if (compressedPatchSize < PATCH_RATIO_THRESHOLD * compressedFullSize) {
          chosenPatch = diffRes.stdout;
        }
      }
    }

    if (chosenPatch !== null) {
      frameEntries.push({
        path: relPath,
        status: "M",
        mode,
        kind: "patch",
        byteLength: chosenPatch.length,
        sha256: fullSha,
        baseBlobOid: indexInfo!.blobOid,
      });
      payloads.push(chosenPatch);
      patchCount += 1;
    } else {
      frameEntries.push({
        path: relPath,
        status: indexInfo ? "M" : "A",
        mode,
        kind: "full",
        byteLength: fullBuf.length,
        sha256: fullSha,
        baseBlobOid: indexInfo?.blobOid ?? null,
      });
      payloads.push(fullBuf);
    }
  }

  const rawFrame = encodeDeltaFrame(frameEntries, payloads);
  const allAlreadyCompressed =
    frameEntries.length > 0 &&
    frameEntries.every(
      (e) => e.kind === "delete" || (e.kind === "full" && isAlreadyCompressedPath(e.path)),
    );
  const effectiveEncoding: SupportedEncoding = allAlreadyCompressed ? "identity" : encoding;
  const packed = compressBuffer(rawFrame, effectiveEncoding);

  ensureTransfersDir(dataDir, jobId);
  const artifactPath = getSourceArtifactPath(dataDir, jobId, "delta");
  await atomicWriteFile(artifactPath, packed);
  const artifactSha256 = sha256Hex(packed);

  return {
    jobId,
    encoding: effectiveEncoding,
    rawBytes: totalRawBytes,
    packedBytes: packed.length,
    artifactSha256,
    fileCount: frameEntries.length,
    patchCount,
    skippedSecretPaths: skippedSecretPaths.slice(0, 512),
  };
}

function assertNoCaseCollision(entries: readonly DeltaFrameEntryHeader[]): void {
  const folded = new Map<string, string>();
  for (const entry of entries) {
    const key = entry.path.normalize("NFC").toLowerCase();
    const prev = folded.get(key);
    if (prev !== undefined && prev !== entry.path) {
      throw new GitExecError(
        "GIT_FAILED",
        `CASE_COLLISION: "${prev}" and "${entry.path}" collide on case-insensitive filesystems.`,
      );
    }
    folded.set(key, entry.path);
  }
}

const ALLOWED_PATCH_MODES = new Set(["100644", "100755"]);
const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * Strictly validate that a `kind: "patch"` payload targets ONLY `expectedPath`,
 * contains exactly one `diff --git` section, and never introduces symlinks
 * (`120000`), submodules (`160000`), renames/copies, or binary patches before
 * `git apply` ever touches the working tree.
 */
function assertSingleFilePatchPayload(payload: Buffer, expectedPath: string): void {
  if (payload.includes(0)) {
    throw new GitExecError(
      "GIT_INVALID_ARG",
      `INVALID_PATCH: binary/NUL content rejected for patch entry ${expectedPath}.`,
    );
  }
  const normalized = payload.toString("utf8").replace(/\r\n/g, "\n");
  if (normalized.includes("\r")) {
    throw new GitExecError(
      "GIT_INVALID_ARG",
      `INVALID_PATCH: bare CR (\\r) rejected for patch entry ${expectedPath}.`,
    );
  }
  const lines = normalized.split("\n");
  // Drop a single trailing empty element produced by final newline.
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  if (lines.length === 0) {
    throw new GitExecError(
      "GIT_INVALID_ARG",
      `INVALID_PATCH: empty patch payload for ${expectedPath}.`,
    );
  }

  const expectedDiffHeader = `diff --git a/${expectedPath} b/${expectedPath}`;
  if (lines[0] !== expectedDiffHeader) {
    throw new GitExecError(
      "GIT_INVALID_ARG",
      `INVALID_PATCH: patch header mismatch for ${expectedPath} (got "${lines[0]}").`,
    );
  }

  let idx = 1;
  let sawFromHeader = false;
  let sawToHeader = false;
  let fromIsDevNull = false;
  let toIsDevNull = false;
  let sawModeChange = false;
  // Parse strictly single-file headers until the first hunk or EOF.
  while (idx < lines.length) {
    const line = lines[idx]!;
    if (line.startsWith("@@ ")) break;
    if (line.startsWith("diff --git ")) {
      throw new GitExecError(
        "GIT_INVALID_ARG",
        `INVALID_PATCH: multi-file patch rejected for ${expectedPath}.`,
      );
    }
    if (
      line.startsWith("rename from ") ||
      line.startsWith("rename to ") ||
      line.startsWith("copy from ") ||
      line.startsWith("copy to ") ||
      line.startsWith("similarity index ") ||
      line.startsWith("dissimilarity index ") ||
      line === "GIT binary patch" ||
      line.startsWith("Binary files ")
    ) {
      throw new GitExecError(
        "GIT_INVALID_ARG",
        `INVALID_PATCH: disallowed patch directive "${line.slice(0, 64)}" for ${expectedPath}.`,
      );
    }
    if (line.startsWith("new file mode ")) {
      const mode = line.slice("new file mode ".length).trim();
      if (!ALLOWED_PATCH_MODES.has(mode)) {
        throw new GitExecError(
          "GIT_INVALID_ARG",
          `INVALID_PATCH: disallowed file mode "${mode}" for ${expectedPath}.`,
        );
      }
      sawModeChange = true;
      idx += 1;
      continue;
    }
    if (line.startsWith("deleted file mode ")) {
      const mode = line.slice("deleted file mode ".length).trim();
      if (!ALLOWED_PATCH_MODES.has(mode)) {
        throw new GitExecError(
          "GIT_INVALID_ARG",
          `INVALID_PATCH: disallowed file mode "${mode}" for ${expectedPath}.`,
        );
      }
      sawModeChange = true;
      idx += 1;
      continue;
    }
    if (line.startsWith("old mode ")) {
      const mode = line.slice("old mode ".length).trim();
      if (!ALLOWED_PATCH_MODES.has(mode)) {
        throw new GitExecError(
          "GIT_INVALID_ARG",
          `INVALID_PATCH: disallowed old mode "${mode}" for ${expectedPath}.`,
        );
      }
      sawModeChange = true;
      idx += 1;
      continue;
    }
    if (line.startsWith("new mode ")) {
      const mode = line.slice("new mode ".length).trim();
      if (!ALLOWED_PATCH_MODES.has(mode)) {
        throw new GitExecError(
          "GIT_INVALID_ARG",
          `INVALID_PATCH: disallowed new mode "${mode}" for ${expectedPath}.`,
        );
      }
      sawModeChange = true;
      idx += 1;
      continue;
    }
    if (line.startsWith("index ")) {
      const parts = line.slice("index ".length).trim().split(/\s+/);
      if (parts.length > 2 || !/^[0-9a-f]+\.\.[0-9a-f]+$/i.test(parts[0] ?? "")) {
        throw new GitExecError(
          "GIT_INVALID_ARG",
          `INVALID_PATCH: malformed index header for ${expectedPath}.`,
        );
      }
      if (parts.length === 2 && !ALLOWED_PATCH_MODES.has(parts[1]!)) {
        throw new GitExecError(
          "GIT_INVALID_ARG",
          `INVALID_PATCH: disallowed index mode "${parts[1]}" for ${expectedPath}.`,
        );
      }
      idx += 1;
      continue;
    }
    if (line.startsWith("--- ")) {
      if (sawFromHeader) {
        throw new GitExecError(
          "GIT_INVALID_ARG",
          `INVALID_PATCH: duplicate source path header for ${expectedPath}.`,
        );
      }
      const isDevNull = line === "--- /dev/null";
      const isExactOrTab =
        line === `--- a/${expectedPath}` || line === `--- a/${expectedPath}\t`;
      if (!isDevNull && !isExactOrTab) {
        throw new GitExecError(
          "GIT_INVALID_ARG",
          `INVALID_PATCH: source path header mismatch for ${expectedPath} (got "${line}").`,
        );
      }
      sawFromHeader = true;
      fromIsDevNull = isDevNull;
      idx += 1;
      continue;
    }
    if (line.startsWith("+++ ")) {
      if (sawToHeader) {
        throw new GitExecError(
          "GIT_INVALID_ARG",
          `INVALID_PATCH: duplicate target path header for ${expectedPath}.`,
        );
      }
      const isDevNull = line === "+++ /dev/null";
      const isExactOrTab =
        line === `+++ b/${expectedPath}` || line === `+++ b/${expectedPath}\t`;
      if (!isDevNull && !isExactOrTab) {
        throw new GitExecError(
          "GIT_INVALID_ARG",
          `INVALID_PATCH: target path header mismatch for ${expectedPath} (got "${line}").`,
        );
      }
      sawToHeader = true;
      toIsDevNull = isDevNull;
      idx += 1;
      continue;
    }
    throw new GitExecError(
      "GIT_INVALID_ARG",
      `INVALID_PATCH: unexpected patch header line "${line.slice(0, 64)}" for ${expectedPath}.`,
    );
  }

  if (fromIsDevNull && toIsDevNull) {
    throw new GitExecError(
      "GIT_INVALID_ARG",
      `INVALID_PATCH: both --- /dev/null and +++ /dev/null rejected for ${expectedPath}.`,
    );
  }

  // Validate hunk structure strictly so a trailing `diff --git` cannot be smuggled in.
  let hunkCount = 0;
  while (idx < lines.length) {
    const line = lines[idx]!;
    const match = HUNK_HEADER_RE.exec(line);
    if (!match) {
      throw new GitExecError(
        "GIT_INVALID_ARG",
        `INVALID_PATCH: expected hunk header for ${expectedPath}, got "${line.slice(0, 64)}".`,
      );
    }
    hunkCount += 1;
    let oldRemaining = match[2] === undefined ? 1 : Number.parseInt(match[2], 10);
    let newRemaining = match[4] === undefined ? 1 : Number.parseInt(match[4], 10);
    idx += 1;
    while (oldRemaining > 0 || newRemaining > 0) {
      if (idx >= lines.length) {
        throw new GitExecError(
          "GIT_INVALID_ARG",
          `INVALID_PATCH: truncated hunk for ${expectedPath}.`,
        );
      }
      const hLine = lines[idx]!;
      if (hLine.startsWith("\\ No newline at end of file")) {
        idx += 1;
        continue;
      }
      if (hLine.startsWith("+")) {
        if (newRemaining <= 0) {
          throw new GitExecError(
            "GIT_INVALID_ARG",
            `INVALID_PATCH: extra added line outside hunk range for ${expectedPath}.`,
          );
        }
        newRemaining -= 1;
      } else if (hLine.startsWith("-")) {
        if (oldRemaining <= 0) {
          throw new GitExecError(
            "GIT_INVALID_ARG",
            `INVALID_PATCH: extra removed line outside hunk range for ${expectedPath}.`,
          );
        }
        oldRemaining -= 1;
      } else if (hLine.startsWith(" ") || hLine === "") {
        if (oldRemaining <= 0 || newRemaining <= 0) {
          throw new GitExecError(
            "GIT_INVALID_ARG",
            `INVALID_PATCH: extra context line outside hunk range for ${expectedPath}.`,
          );
        }
        oldRemaining -= 1;
        newRemaining -= 1;
      } else {
        throw new GitExecError(
          "GIT_INVALID_ARG",
          `INVALID_PATCH: malformed hunk line for ${expectedPath}.`,
        );
      }
      idx += 1;
    }
    // Optional trailing "\ No newline at end of file" right after hunk end.
    while (idx < lines.length && lines[idx]!.startsWith("\\ No newline at end of file")) {
      idx += 1;
    }
  }

  if (!sawModeChange && hunkCount === 0) {
    throw new GitExecError(
      "GIT_INVALID_ARG",
      `INVALID_PATCH: empty patch header without mode change or hunk for ${expectedPath}.`,
    );
  }
}

async function currentFileShaOrNull(absPath: string): Promise<string | null> {
  try {
    const stat = lstatSync(absPath);
    if (stat.isSymbolicLink()) {
      throw new GitExecError("GIT_INVALID_ARG", `SYMLINK_BLOCKED: ${absPath} is a symlink.`);
    }
    if (!stat.isFile()) return null;
    return await sha256FileHex(absPath);
  } catch (err) {
    if (err instanceof GitExecError) throw err;
    return null;
  }
}

export async function applyFileDelta(
  dataDir: string,
  input: {
    readonly jobId: string;
    readonly repoPath: string;
    readonly targetWorktreePath?: string;
    readonly expectedArtifactSha256: string;
    readonly encoding: SupportedEncoding;
    readonly destination: "isolated_worktree" | "staging_patch" | "direct_worktree";
    readonly expectedTargetHashes?: Readonly<Record<string, string | null>>;
    readonly createTargetDir?: boolean;
    readonly allowedCloneRoots?: readonly string[];
    readonly initGitRepo?: boolean;
    readonly dietMode?: boolean;
  },
  signal?: AbortSignal,
) {
  const jobId = assertSafeId(input.jobId, "jobId");
  const artifactPath = await assembleVerifiedArtifact(
    dataDir,
    jobId,
    "delta",
    input.expectedArtifactSha256,
  );
  const packed = await fs.readFile(artifactPath);
  const decompressed = decompressBuffer(packed, input.encoding);
  const { header, payloads } = decodeDeltaFrame(decompressed);

  for (const entry of header.entries) {
    const norm = normalizeRelativePosixPath(entry.path);
    if (!norm.ok) {
      throw new GitExecError("GIT_INVALID_ARG", `Invalid entry path "${entry.path}": ${norm.reason}`);
    }
    entry.path = norm.path;
    if (isGitDirPath(entry.path)) {
      throw new GitExecError(
        "GIT_INVALID_ARG",
        `GIT_DIR_BLOCKED: refusing to apply .git path ${entry.path}.`,
      );
    }
    if (isSecretPath(entry.path)) {
      throw new GitExecError("GIT_INVALID_ARG", `SECRET_BLOCKED: refusing to apply secret path ${entry.path}.`);
    }
  }
  assertNoCaseCollision(header.entries);

  if (input.destination === "staging_patch") {
    const stagingDir = path.join(path.resolve(dataDir), "staging", jobId);
    await fs.mkdir(stagingDir, { recursive: true, mode: 0o700 });
    const patchSections: string[] = [];
    let appliedCount = 0;
    let deletedCount = 0;

    for (let i = 0; i < header.entries.length; i += 1) {
      const entry = header.entries[i]!;
      const payload = payloads[i]!;
      if (entry.kind === "patch") {
        assertSingleFilePatchPayload(payload, entry.path);
        patchSections.push(payload.toString("utf8"));
        appliedCount += 1;
      } else if (entry.kind === "full") {
        const destFile = path.join(stagingDir, "files", entry.path);
        const { resolvedPath } = resolveContainedRealPath(path.join(stagingDir, "files"), destFile);
        await atomicWriteFile(resolvedPath, payload, entry.mode === "100755" ? 0o755 : 0o644);
        appliedCount += 1;
      } else {
        patchSections.push(`# DELETE ${entry.path}\n`);
        deletedCount += 1;
      }
    }

    const stagingPatchPath = path.join(stagingDir, "changes.patch");
    await atomicWriteFile(stagingPatchPath, patchSections.join("\n"));
    await atomicWriteFile(
      path.join(stagingDir, "manifest.json"),
      JSON.stringify({ jobId, entries: header.entries }, null, 2),
    );
    return {
      jobId,
      appliedCount,
      deletedCount,
      stagingPatchPath,
      targetPath: stagingDir,
      conflicts: [] as string[],
    };
  }

  let targetRootRaw: string;
  if (input.destination === "isolated_worktree") {
    if (!input.targetWorktreePath) {
      throw new GitExecError(
        "GIT_INVALID_ARG",
        "targetWorktreePath is required when destination is isolated_worktree.",
      );
    }
    const worktreesRoot = path.join(path.resolve(dataDir), "worktrees");
    const checked = resolveContainedRealPath(worktreesRoot, input.targetWorktreePath);
    targetRootRaw = checked.resolvedPath;
  } else {
    targetRootRaw = path.resolve(input.targetWorktreePath ?? input.repoPath);
    if (input.createTargetDir || (input.allowedCloneRoots && input.allowedCloneRoots.length > 0)) {
      const roots = input.allowedCloneRoots ?? [];
      if (roots.length === 0 || !isRealPathWithinAllowedRoots(targetRootRaw, roots)) {
        throw new GitExecError(
          "GIT_INVALID_ARG",
          `PATH_OUTSIDE_ROOT: ${targetRootRaw} is outside allowedCloneRoots (or escapes via symlink).`,
        );
      }
    }
    // Guard migration targets (`createTargetDir` / `initGitRepo`) with the exact
    // same TARGET_NOT_EMPTY invariant enforced by `cloneFromBundle`.
    if (input.createTargetDir || input.initGitRepo) {
      if (existsSync(targetRootRaw)) {
        const stat = lstatSync(targetRootRaw);
        if (!stat.isDirectory()) {
          throw new GitExecError(
            "GIT_FAILED",
            `TARGET_NOT_EMPTY: migration destination ${targetRootRaw} already exists and is not an empty directory.`,
          );
        }
        const existing = await fs.readdir(targetRootRaw);
        if (existing.length > 0) {
          throw new GitExecError(
            "GIT_FAILED",
            `TARGET_NOT_EMPTY: migration destination ${targetRootRaw} already exists and is non-empty.`,
          );
        }
      }
      if (input.createTargetDir && !existsSync(targetRootRaw)) {
        await fs.mkdir(targetRootRaw, { recursive: true });
      }
    }
  }
  const realTargetRoot = realpathSync(targetRootRaw);
  if (
    input.destination === "direct_worktree" &&
    input.allowedCloneRoots &&
    input.allowedCloneRoots.length > 0 &&
    !isRealPathWithinAllowedRoots(targetRootRaw, input.allowedCloneRoots)
  ) {
    throw new GitExecError(
      "GIT_INVALID_ARG",
      `PATH_OUTSIDE_ROOT: ${targetRootRaw} escapes allowedCloneRoots.`,
    );
  }

  return withRepoMutex(realTargetRoot, async () => {
    const conflicts: string[] = [];
    let appliedCount = 0;
    let deletedCount = 0;
    const tempPatchDir = path.join(path.resolve(dataDir), "staging", `.tmp-${jobId}-${makeTempSuffix()}`);

    try {
      for (let i = 0; i < header.entries.length; i += 1) {
        const entry = header.entries[i]!;
        const payload = payloads[i]!;
        const candidateAbs = path.join(realTargetRoot, entry.path);
        const { resolvedPath } = resolveContainedRealPath(realTargetRoot, candidateAbs);

        const currentHash = await currentFileShaOrNull(resolvedPath);
        if (
          input.expectedTargetHashes &&
          Object.prototype.hasOwnProperty.call(input.expectedTargetHashes, entry.path)
        ) {
          const expected = input.expectedTargetHashes[entry.path];
          const normalizedExpected = expected ? expected.toLowerCase() : null;
          if (currentHash !== normalizedExpected) {
            conflicts.push(entry.path);
            continue;
          }
        }

        if (entry.kind === "delete") {
          if (existsSync(resolvedPath)) {
            await fs.unlink(resolvedPath);
            deletedCount += 1;
          }
          continue;
        }

        if (entry.kind === "patch") {
          assertSingleFilePatchPayload(payload, entry.path);
          await fs.mkdir(tempPatchDir, { recursive: true, mode: 0o700 });
          const patchFile = path.join(tempPatchDir, `item-${i}.patch`);
          await atomicWriteFile(patchFile, payload);

          const checkRes = await runGit({
            cwd: realTargetRoot,
            args: ["apply", "--check", patchFile],
            allowNonZeroExit: true,
            ...(signal ? { signal } : {}),
          });
          if (checkRes.exitCode !== 0) {
            conflicts.push(entry.path);
            continue;
          }

          await runGit({
            cwd: realTargetRoot,
            args: ["apply", patchFile],
            retryIndexLock: true,
            ...(signal ? { signal } : {}),
          });

          if (entry.sha256) {
            const afterSha = await sha256FileHex(resolvedPath);
            if (afterSha !== entry.sha256.toLowerCase()) {
              throw new GitExecError(
                "GIT_FAILED",
                `PATCH_HASH_MISMATCH: applied patch for ${entry.path} produced ${afterSha}, expected ${entry.sha256}.`,
              );
            }
          }
          chmodSync(resolvedPath, entry.mode === "100755" ? 0o755 : 0o644);
          appliedCount += 1;
          continue;
        }

        // kind === "full"
        if (entry.sha256) {
          const payloadSha = sha256Hex(payload);
          if (payloadSha !== entry.sha256.toLowerCase()) {
            throw new GitExecError(
              "GIT_FAILED",
              `PAYLOAD_DIGEST_MISMATCH: ${entry.path} expected ${entry.sha256}, got ${payloadSha}.`,
            );
          }
        }
        const targetMode = entry.mode === "100755" ? 0o755 : 0o644;
        await atomicWriteFile(resolvedPath, payload, targetMode);
        chmodSync(resolvedPath, targetMode);
        appliedCount += 1;
      }
      if (input.initGitRepo && !existsSync(path.join(realTargetRoot, ".git"))) {
        await runGit({
          cwd: realTargetRoot,
          args: ["init", "-b", "main"],
          ...(signal ? { signal } : {}),
        });
      }
      if (input.dietMode && existsSync(path.join(realTargetRoot, ".git"))) {
        await runGit({
          cwd: realTargetRoot,
          args: ["config", "gangway.diet", "true"],
          ...(signal ? { signal } : {}),
        });
      }
    } finally {
      await fs.rm(tempPatchDir, { recursive: true, force: true }).catch(() => undefined);
    }

    return {
      jobId,
      appliedCount,
      deletedCount,
      stagingPatchPath: null,
      targetPath: realTargetRoot,
      conflicts: conflicts.slice(0, 512),
    };
  });
}
