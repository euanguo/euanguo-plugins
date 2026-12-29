import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { sha256Hex } from "../shared/runtime-utils.ts";
import { assertSafeId, GitExecError, makeTempSuffix } from "./git-exec.ts";

export { sha256Hex };

export type ArtifactKind = "bundle" | "delta";

interface ChunkManifest {
  version: 1;
  jobId: string;
  artifactKind: ArtifactKind;
  totalChunks: number;
  chunks: Record<string, { sha256: string; sizeBytes: number }>;
  updatedAtMs: number;
}

const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_TOTAL_BYTES = 512 * 1024 * 1024;
const manifestLocks = new Map<string, Promise<unknown>>();

async function withManifestLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = manifestLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => gate, () => gate);
  manifestLocks.set(key, tail);
  await prev.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
    if (manifestLocks.get(key) === tail) {
      manifestLocks.delete(key);
    }
  }
}

export async function sha256FileHex(filePath: string): Promise<string> {
  const handle = await fs.open(filePath, "r");
  const hash = createHash("sha256");
  const buf = Buffer.allocUnsafe(256 * 1024);
  try {
    let offset = 0;
    while (true) {
      const { bytesRead } = await handle.read(buf, 0, buf.length, offset);
      if (bytesRead === 0) break;
      hash.update(buf.subarray(0, bytesRead));
      offset += bytesRead;
    }
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

export function getTransfersRoot(dataDir: string): string {
  return path.join(path.resolve(dataDir), "transfers");
}

export function getJobTransferDir(dataDir: string, jobId: string): string {
  const safeId = assertSafeId(jobId, "jobId");
  return path.join(getTransfersRoot(dataDir), safeId);
}

export function getSourceArtifactPath(
  dataDir: string,
  jobId: string,
  artifactKind: ArtifactKind,
): string {
  return path.join(getJobTransferDir(dataDir, jobId), `${artifactKind}.bin`);
}

export function getAssembledArtifactPath(
  dataDir: string,
  jobId: string,
  artifactKind: ArtifactKind,
): string {
  return path.join(getJobTransferDir(dataDir, jobId), `${artifactKind}.assembled.bin`);
}

function getChunkDir(dataDir: string, jobId: string, artifactKind: ArtifactKind): string {
  return path.join(getJobTransferDir(dataDir, jobId), `chunks-${artifactKind}`);
}

function getManifestPath(dataDir: string, jobId: string, artifactKind: ArtifactKind): string {
  return path.join(getChunkDir(dataDir, jobId, artifactKind), "manifest.json");
}

export async function atomicWriteFile(
  targetPath: string,
  data: Buffer | string,
  mode = 0o600,
  options: { readonly sync?: boolean } = {},
): Promise<void> {
  const shouldSync = options.sync ?? true;
  await fs.mkdir(path.dirname(targetPath), { recursive: true, mode: 0o700 });
  const tmpPath = `${targetPath}.${makeTempSuffix()}.tmp`;
  const handle = await fs.open(tmpPath, "w", mode);
  try {
    await handle.writeFile(data);
    if (shouldSync) {
      await handle.sync();
    }
  } catch (err) {
    await handle.close().catch(() => undefined);
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
  await handle.close();
  await fs.rename(tmpPath, targetPath);
}

function readManifestSync(manifestPath: string): ChunkManifest | null {
  try {
    const raw = readFileSync(manifestPath, "utf8");
    const parsed = JSON.parse(raw) as ChunkManifest;
    if (
      parsed &&
      parsed.version === 1 &&
      typeof parsed.totalChunks === "number" &&
      typeof parsed.chunks === "object" &&
      parsed.chunks !== null
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export async function readChunk(
  dataDir: string,
  input: {
    readonly jobId: string;
    readonly artifactKind: ArtifactKind;
    readonly chunkIndex: number;
    readonly offsetBytes: number;
    readonly lengthBytes: number;
  },
): Promise<{
  jobId: string;
  chunkIndex: number;
  byteLength: number;
  chunkSha256: string;
  payloadBase64: string;
  eof: boolean;
}> {
  const sourcePath = getSourceArtifactPath(dataDir, input.jobId, input.artifactKind);
  const assembledPath = getAssembledArtifactPath(dataDir, input.jobId, input.artifactKind);
  const filePath = existsSync(sourcePath) ? sourcePath : assembledPath;

  const handle = await fs.open(filePath, "r");
  try {
    const stat = await handle.stat();
    if (input.offsetBytes >= stat.size) {
      const empty = Buffer.alloc(0);
      return {
        jobId: input.jobId,
        chunkIndex: input.chunkIndex,
        byteLength: 0,
        chunkSha256: sha256Hex(empty),
        payloadBase64: "",
        eof: true,
      };
    }

    const toRead = Math.min(input.lengthBytes, stat.size - input.offsetBytes);
    const buffer = Buffer.allocUnsafe(toRead);
    let totalRead = 0;
    while (totalRead < toRead) {
      const { bytesRead } = await handle.read(
        buffer,
        totalRead,
        toRead - totalRead,
        input.offsetBytes + totalRead,
      );
      if (bytesRead === 0) break;
      totalRead += bytesRead;
    }

    const slice = buffer.subarray(0, totalRead);
    const eof = input.offsetBytes + totalRead >= stat.size;
    return {
      jobId: input.jobId,
      chunkIndex: input.chunkIndex,
      byteLength: slice.length,
      chunkSha256: sha256Hex(slice),
      payloadBase64: slice.toString("base64"),
      eof,
    };
  } finally {
    await handle.close();
  }
}

export async function writeChunk(
  dataDir: string,
  input: {
    readonly jobId: string;
    readonly artifactKind: ArtifactKind;
    readonly chunkIndex: number;
    readonly totalChunks: number;
    readonly chunkSha256: string;
    readonly payloadBase64: string;
    readonly allowTailResize?: boolean;
  },
): Promise<{
  jobId: string;
  chunkIndex: number;
  accepted: boolean;
  alreadyPresent: boolean;
  completedChunks: number;
}> {
  if (input.chunkIndex >= input.totalChunks) {
    throw new GitExecError(
      "GIT_INVALID_ARG",
      `chunkIndex (${input.chunkIndex}) must be < totalChunks (${input.totalChunks}).`,
    );
  }

  const expectedHash = input.chunkSha256.toLowerCase();
  const payload = Buffer.from(input.payloadBase64, "base64");
  const actualHash = sha256Hex(payload);
  if (actualHash !== expectedHash) {
    throw new GitExecError(
      "GIT_FAILED",
      `CHUNK_DIGEST_MISMATCH: chunk ${input.chunkIndex} expected ${expectedHash}, got ${actualHash}.`,
    );
  }

  const chunkDir = getChunkDir(dataDir, input.jobId, input.artifactKind);
  const manifestPath = getManifestPath(dataDir, input.jobId, input.artifactKind);
  const chunkPath = path.join(chunkDir, `chunk-${input.chunkIndex}.bin`);
  const partPath = path.join(chunkDir, `chunk-${input.chunkIndex}.part`);
  const lockKey = `${chunkDir}:${input.artifactKind}`;

  return withManifestLock(lockKey, async () => {
    await fs.mkdir(chunkDir, { recursive: true, mode: 0o700 });

    const existingManifest = readManifestSync(manifestPath) ?? {
      version: 1 as const,
      jobId: input.jobId,
      artifactKind: input.artifactKind,
      totalChunks: input.totalChunks,
      chunks: {},
      updatedAtMs: Date.now(),
    };
    if (existingManifest.totalChunks !== input.totalChunks) {
      if (!input.allowTailResize) {
        throw new GitExecError(
          "GIT_FAILED",
          `CHUNK_MANIFEST_CONFLICT: totalChunks mismatch (${existingManifest.totalChunks} vs ${input.totalChunks}).`,
        );
      }
      if (input.totalChunks <= input.chunkIndex) {
        throw new GitExecError(
          "GIT_INVALID_ARG",
          `totalChunks (${input.totalChunks}) must be > chunkIndex (${input.chunkIndex}).`,
        );
      }
      existingManifest.totalChunks = input.totalChunks;
    }

    if (existsSync(chunkPath)) {
      const existingHash = await sha256FileHex(chunkPath);
      if (existingHash === expectedHash) {
        if (!existingManifest.chunks[String(input.chunkIndex)]) {
          existingManifest.chunks[String(input.chunkIndex)] = {
            sha256: expectedHash,
            sizeBytes: payload.length,
          };
          existingManifest.updatedAtMs = Date.now();
          await atomicWriteFile(manifestPath, JSON.stringify(existingManifest), 0o600, { sync: false });
        }
        return {
          jobId: input.jobId,
          chunkIndex: input.chunkIndex,
          accepted: true,
          alreadyPresent: true,
          completedChunks: Object.keys(existingManifest.chunks).length,
        };
      }
      const existingMeta = existingManifest.chunks[String(input.chunkIndex)];
      const canReplaceResizedTail =
        Boolean(input.allowTailResize) && existingMeta?.sizeBytes !== payload.length;
      if (!canReplaceResizedTail) {
        throw new GitExecError(
          "GIT_FAILED",
          `CHUNK_CONFLICT: chunk ${input.chunkIndex} already exists with a different digest.`,
        );
      }
    }

    const handle = await fs.open(partPath, "w", 0o600);
    try {
      await handle.writeFile(payload);
    } catch (err) {
      await handle.close().catch(() => undefined);
      await fs.rm(partPath, { force: true }).catch(() => undefined);
      throw err;
    }
    await handle.close();
    await fs.rename(partPath, chunkPath);

    existingManifest.chunks[String(input.chunkIndex)] = {
      sha256: expectedHash,
      sizeBytes: payload.length,
    };
    existingManifest.updatedAtMs = Date.now();
    await atomicWriteFile(manifestPath, JSON.stringify(existingManifest), 0o600, { sync: false });

    return {
      jobId: input.jobId,
      chunkIndex: input.chunkIndex,
      accepted: true,
      alreadyPresent: false,
      completedChunks: Object.keys(existingManifest.chunks).length,
    };
  });
}

/**
 * Assemble received chunks into a single verified artifact file, or verify an
 * existing local source artifact when no chunks directory exists.
 */
export async function assembleVerifiedArtifact(
  dataDir: string,
  jobId: string,
  artifactKind: ArtifactKind,
  expectedSha256: string,
): Promise<string> {
  const expectedLower = expectedSha256.toLowerCase();
  const chunkDir = getChunkDir(dataDir, jobId, artifactKind);
  const manifestPath = getManifestPath(dataDir, jobId, artifactKind);

  if (existsSync(manifestPath)) {
    const manifest = readManifestSync(manifestPath);
    if (!manifest) {
      throw new GitExecError("GIT_FAILED", `Corrupt chunk manifest for job ${jobId}.`);
    }
    for (let i = 0; i < manifest.totalChunks; i += 1) {
      const entry = manifest.chunks[String(i)];
      if (!entry) {
        throw new GitExecError(
          "GIT_FAILED",
          `INCOMPLETE_TRANSFER: missing chunk ${i} of ${manifest.totalChunks} for job ${jobId}.`,
        );
      }
    }

    const assembledPath = getAssembledArtifactPath(dataDir, jobId, artifactKind);
    const tmpPath = `${assembledPath}.${makeTempSuffix()}.tmp`;
    const hash = createHash("sha256");
    const outHandle = await fs.open(tmpPath, "w", 0o600);
    const readBuf = Buffer.allocUnsafe(256 * 1024);

    try {
      for (let i = 0; i < manifest.totalChunks; i += 1) {
        const meta = manifest.chunks[String(i)]!;
        const chunkPath = path.join(chunkDir, `chunk-${i}.bin`);
        const chunkHash = createHash("sha256");
        const inHandle = await fs.open(chunkPath, "r");
        try {
          let offset = 0;
          while (true) {
            const { bytesRead } = await inHandle.read(readBuf, 0, readBuf.length, offset);
            if (bytesRead === 0) break;
            const view = readBuf.subarray(0, bytesRead);
            chunkHash.update(view);
            hash.update(view);
            await outHandle.write(view, 0, bytesRead);
            offset += bytesRead;
          }
        } finally {
          await inHandle.close();
        }
        const actualChunkHex = chunkHash.digest("hex");
        if (actualChunkHex !== meta.sha256.toLowerCase()) {
          throw new GitExecError(
            "GIT_FAILED",
            `CHUNK_DIGEST_MISMATCH: chunk ${i} corrupted on disk.`,
          );
        }
      }
      await outHandle.sync();
    } catch (err) {
      await outHandle.close().catch(() => undefined);
      await fs.rm(tmpPath, { force: true }).catch(() => undefined);
      throw err;
    }
    await outHandle.close();

    const actualSha = hash.digest("hex");
    if (actualSha !== expectedLower) {
      await fs.rm(tmpPath, { force: true }).catch(() => undefined);
      throw new GitExecError(
        "GIT_FAILED",
        `ARTIFACT_DIGEST_MISMATCH: expected ${expectedLower}, got ${actualSha}.`,
      );
    }
    await fs.rename(tmpPath, assembledPath);
    return assembledPath;
  }

  const sourcePath = getSourceArtifactPath(dataDir, jobId, artifactKind);
  if (!existsSync(sourcePath)) {
    throw new GitExecError(
      "GIT_FAILED",
      `ARTIFACT_MISSING: no ${artifactKind} artifact found for job ${jobId}.`,
    );
  }
  const actualSha = await sha256FileHex(sourcePath);
  if (actualSha !== expectedLower) {
    throw new GitExecError(
      "GIT_FAILED",
      `ARTIFACT_DIGEST_MISMATCH: expected ${expectedLower}, got ${actualSha}.`,
    );
  }
  return sourcePath;
}

function measureDir(dirPath: string): { sizeBytes: number; latestMtimeMs: number } {
  let sizeBytes = 0;
  let latestMtimeMs = 0;
  const stack = [dirPath];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries;
    try {
      const stat = lstatSync(current);
      if (stat.mtimeMs > latestMtimeMs) latestMtimeMs = stat.mtimeMs;
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      try {
        const stat = lstatSync(full);
        if (stat.mtimeMs > latestMtimeMs) latestMtimeMs = stat.mtimeMs;
        if (stat.isDirectory()) {
          stack.push(full);
        } else if (stat.isFile()) {
          sizeBytes += stat.size;
        }
      } catch {
        continue;
      }
    }
  }
  return { sizeBytes, latestMtimeMs };
}

export function cleanupTransfers(
  dataDir: string,
  input: {
    readonly preserveJobIds: readonly string[];
    readonly removeJobIds?: readonly string[];
    readonly maxAgeMs?: number;
    readonly maxTotalBytes?: number;
  },
): { removedCount: number; reclaimedBytes: number } {
  const root = getTransfersRoot(dataDir);
  if (!existsSync(root)) {
    return { removedCount: 0, reclaimedBytes: 0 };
  }

  const maxAgeMs = input.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  const maxTotalBytes = input.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const preserve = new Set(input.preserveJobIds);
  const explicitRemove = new Set(input.removeJobIds ?? []);
  const now = Date.now();

  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return { removedCount: 0, reclaimedBytes: 0 };
  }

  interface JobDirStat {
    jobId: string;
    dirPath: string;
    sizeBytes: number;
    mtimeMs: number;
    preserved: boolean;
  }

  const dirs: JobDirStat[] = [];
  let totalBytes = 0;

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dirPath = path.join(root, entry.name);
    const { sizeBytes, latestMtimeMs } = measureDir(dirPath);
    totalBytes += sizeBytes;
    dirs.push({
      jobId: entry.name,
      dirPath,
      sizeBytes,
      mtimeMs: latestMtimeMs,
      preserved: preserve.has(entry.name),
    });
  }

  let removedCount = 0;
  let reclaimedBytes = 0;
  const remaining: JobDirStat[] = [];

  for (const item of dirs) {
    const shouldImmediateRemove = !item.preserved && explicitRemove.has(item.jobId);
    if (shouldImmediateRemove || (!item.preserved && now - item.mtimeMs > maxAgeMs)) {
      rmSync(item.dirPath, { recursive: true, force: true });
      removedCount += 1;
      reclaimedBytes += item.sizeBytes;
      totalBytes -= item.sizeBytes;
    } else {
      remaining.push(item);
    }
  }

  if (totalBytes > maxTotalBytes) {
    const evictable = remaining
      .filter((item) => !item.preserved)
      .sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const item of evictable) {
      if (totalBytes <= maxTotalBytes) break;
      rmSync(item.dirPath, { recursive: true, force: true });
      removedCount += 1;
      reclaimedBytes += item.sizeBytes;
      totalBytes -= item.sizeBytes;
    }
  }

  return { removedCount, reclaimedBytes };
}

export function ensureTransfersDir(dataDir: string, jobId: string): string {
  const dir = getJobTransferDir(dataDir, jobId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

const ALLOWED_RELAY_PATH_RE =
  /^\/api\/v1\/plugins\/[a-z0-9._-]+\/http\/transfers\/(?:probe|chunk)$/i;

function assertValidRelayUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new GitExecError("GIT_INVALID_ARG", "Invalid HTTP relay URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new GitExecError("GIT_INVALID_ARG", "HTTP relay URL must use http or https.");
  }
  if (!ALLOWED_RELAY_PATH_RE.test(parsed.pathname)) {
    throw new GitExecError(
      "GIT_INVALID_ARG",
      `HTTP relay URL path "${parsed.pathname}" is outside allowed Gangway transfer routes.`,
    );
  }
  return parsed;
}

function combineAbortSignals(
  parentSignal: AbortSignal | undefined,
  timeoutMs: number,
): { readonly signal: AbortSignal; readonly cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    const err = new Error(`HTTP relay call timed out after ${timeoutMs}ms.`);
    err.name = "TimeoutError";
    controller.abort(err);
  }, timeoutMs);
  const onParentAbort = () => controller.abort(parentSignal?.reason);
  if (parentSignal?.aborted) {
    clearTimeout(timer);
    controller.abort(parentSignal.reason);
  } else {
    parentSignal?.addEventListener("abort", onParentAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener("abort", onParentAbort);
    },
  };
}

export async function probeHttpRelay(
  input: {
    readonly url: string;
    readonly ticket: string;
    readonly timeoutMs?: number;
  },
  parentSignal?: AbortSignal,
): Promise<{
  reachable: boolean;
  statusCode: number;
  rttMs: number;
  maxChunkBytes?: number;
  error?: string;
}> {
  const url = assertValidRelayUrl(input.url);
  const startMs = Date.now();
  const { signal, cleanup } = combineAbortSignals(parentSignal, input.timeoutMs ?? 3_000);
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${input.ticket}`,
        "Cache-Control": "no-store",
      },
      signal,
    });
    const rttMs = Math.max(0.5, Date.now() - startMs);
    if (!res.ok) {
      return {
        reachable: false,
        statusCode: res.status,
        rttMs,
        error: `HTTP ${res.status}`,
      };
    }
    let maxChunkBytes: number | undefined;
    try {
      const json = (await res.json()) as { ok?: boolean; maxChunkBytes?: unknown };
      if (!json || json.ok !== true) {
        return {
          reachable: false,
          statusCode: res.status,
          rttMs,
          error: "Unexpected probe response body.",
        };
      }
      if (typeof json.maxChunkBytes === "number" && json.maxChunkBytes > 0) {
        maxChunkBytes = Math.floor(json.maxChunkBytes);
      }
    } catch {
      return {
        reachable: false,
        statusCode: res.status,
        rttMs,
        error: "Non-JSON probe response.",
      };
    }
    return {
      reachable: true,
      statusCode: res.status,
      rttMs,
      ...(maxChunkBytes !== undefined ? { maxChunkBytes } : {}),
    };
  } catch (err) {
    const rttMs = Math.max(0.5, Date.now() - startMs);
    const message = err instanceof Error ? err.message : String(err);
    return {
      reachable: false,
      statusCode: 0,
      rttMs,
      error: message.slice(0, 512),
    };
  } finally {
    cleanup();
  }
}

export async function pushChunkHttp(
  dataDir: string,
  input: {
    readonly jobId: string;
    readonly artifactKind: ArtifactKind;
    readonly chunkIndex: number;
    readonly offsetBytes: number;
    readonly lengthBytes: number;
    readonly url: string;
    readonly ticket: string;
    readonly timeoutMs?: number;
  },
  parentSignal?: AbortSignal,
): Promise<{
  jobId: string;
  chunkIndex: number;
  byteLength: number;
  chunkSha256: string;
  eof: boolean;
  statusCode: number;
  accepted: boolean;
}> {
  const url = assertValidRelayUrl(input.url);
  const sourcePath = getSourceArtifactPath(dataDir, input.jobId, input.artifactKind);
  const assembledPath = getAssembledArtifactPath(dataDir, input.jobId, input.artifactKind);
  const filePath = existsSync(sourcePath) ? sourcePath : assembledPath;

  let slice: Buffer;
  let eof: boolean;
  const handle = await fs.open(filePath, "r");
  try {
    const stat = await handle.stat();
    if (input.offsetBytes >= stat.size) {
      slice = Buffer.alloc(0);
      eof = true;
    } else {
      const toRead = Math.min(input.lengthBytes, stat.size - input.offsetBytes);
      const buffer = Buffer.allocUnsafe(toRead);
      let totalRead = 0;
      while (totalRead < toRead) {
        const { bytesRead } = await handle.read(
          buffer,
          totalRead,
          toRead - totalRead,
          input.offsetBytes + totalRead,
        );
        if (bytesRead === 0) break;
        totalRead += bytesRead;
      }
      slice = buffer.subarray(0, totalRead);
      eof = input.offsetBytes + totalRead >= stat.size;
    }
  } finally {
    await handle.close();
  }

  const chunkSha256 = sha256Hex(slice);
  const body = new Uint8Array(slice);
  const { signal, cleanup } = combineAbortSignals(parentSignal, input.timeoutMs ?? 120_000);
  try {
    const res = await fetch(url, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${input.ticket}`,
        "Content-Type": "application/octet-stream",
        "X-Gangway-Job": input.jobId,
        "X-Gangway-Kind": input.artifactKind,
        "X-Gangway-Chunk": String(input.chunkIndex),
        "X-Gangway-Sha256": chunkSha256,
      },
      body,
      signal,
    });
    // Drain body cleanly to reuse keep-alive sockets.
    await res.arrayBuffer().catch(() => undefined);
    return {
      jobId: input.jobId,
      chunkIndex: input.chunkIndex,
      byteLength: slice.length,
      chunkSha256,
      eof,
      statusCode: res.status,
      accepted: res.ok,
    };
  } finally {
    cleanup();
  }
}

export async function pullChunkHttp(
  dataDir: string,
  input: {
    readonly jobId: string;
    readonly artifactKind: ArtifactKind;
    readonly chunkIndex: number;
    readonly totalChunks: number;
    readonly chunkSha256: string;
    readonly url: string;
    readonly ticket: string;
    readonly timeoutMs?: number;
    readonly allowTailResize?: boolean;
  },
  parentSignal?: AbortSignal,
): Promise<{
  jobId: string;
  chunkIndex: number;
  accepted: boolean;
  alreadyPresent: boolean;
  completedChunks: number;
  byteLength: number;
  statusCode: number;
}> {
  if (input.chunkIndex >= input.totalChunks) {
    throw new GitExecError(
      "GIT_INVALID_ARG",
      `chunkIndex (${input.chunkIndex}) must be < totalChunks (${input.totalChunks}).`,
    );
  }
  const url = assertValidRelayUrl(input.url);
  const expectedHash = input.chunkSha256.toLowerCase();
  const chunkDir = getChunkDir(dataDir, input.jobId, input.artifactKind);
  const manifestPath = getManifestPath(dataDir, input.jobId, input.artifactKind);
  const chunkPath = path.join(chunkDir, `chunk-${input.chunkIndex}.bin`);
  const partPath = path.join(chunkDir, `chunk-${input.chunkIndex}.part`);
  const lockKey = `${chunkDir}:${input.artifactKind}`;

  // Fast-path: check if verified chunk already exists on disk before fetching over HTTP!
  const localHit = await withManifestLock(lockKey, async () => {
    if (!existsSync(chunkPath)) return null;
    const existingHash = await sha256FileHex(chunkPath);
    if (existingHash !== expectedHash) return null;
    const stat = lstatSync(chunkPath);
    await fs.mkdir(chunkDir, { recursive: true, mode: 0o700 });
    const existingManifest = readManifestSync(manifestPath) ?? {
      version: 1 as const,
      jobId: input.jobId,
      artifactKind: input.artifactKind,
      totalChunks: input.totalChunks,
      chunks: {},
      updatedAtMs: Date.now(),
    };
    if (existingManifest.totalChunks !== input.totalChunks) {
      if (!input.allowTailResize) {
        throw new GitExecError(
          "GIT_FAILED",
          `CHUNK_MANIFEST_CONFLICT: totalChunks mismatch (${existingManifest.totalChunks} vs ${input.totalChunks}).`,
        );
      }
      existingManifest.totalChunks = input.totalChunks;
    }
    if (!existingManifest.chunks[String(input.chunkIndex)]) {
      existingManifest.chunks[String(input.chunkIndex)] = {
        sha256: expectedHash,
        sizeBytes: stat.size,
      };
      existingManifest.updatedAtMs = Date.now();
      await atomicWriteFile(manifestPath, JSON.stringify(existingManifest), 0o600, { sync: false });
    }
    return {
      jobId: input.jobId,
      chunkIndex: input.chunkIndex,
      accepted: true,
      alreadyPresent: true,
      completedChunks: Object.keys(existingManifest.chunks).length,
      byteLength: stat.size,
      statusCode: 200,
    };
  });
  if (localHit) {
    return localHit;
  }

  const { signal, cleanup } = combineAbortSignals(parentSignal, input.timeoutMs ?? 120_000);
  let payload: Buffer;
  let statusCode: number;
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${input.ticket}`,
        "X-Gangway-Job": input.jobId,
        "X-Gangway-Kind": input.artifactKind,
        "X-Gangway-Chunk": String(input.chunkIndex),
      },
      signal,
    });
    statusCode = res.status;
    if (!res.ok) {
      await res.arrayBuffer().catch(() => undefined);
      return {
        jobId: input.jobId,
        chunkIndex: input.chunkIndex,
        accepted: false,
        alreadyPresent: false,
        completedChunks: 0,
        byteLength: 0,
        statusCode,
      };
    }
    payload = Buffer.from(await res.arrayBuffer());
  } finally {
    cleanup();
  }

  const actualHash = sha256Hex(payload);
  if (actualHash !== expectedHash) {
    throw new GitExecError(
      "GIT_FAILED",
      `CHUNK_DIGEST_MISMATCH: HTTP chunk ${input.chunkIndex} expected ${expectedHash}, got ${actualHash}.`,
    );
  }

  return withManifestLock(lockKey, async () => {
    await fs.mkdir(chunkDir, { recursive: true, mode: 0o700 });
    const existingManifest = readManifestSync(manifestPath) ?? {
      version: 1 as const,
      jobId: input.jobId,
      artifactKind: input.artifactKind,
      totalChunks: input.totalChunks,
      chunks: {},
      updatedAtMs: Date.now(),
    };
    if (existingManifest.totalChunks !== input.totalChunks) {
      if (!input.allowTailResize) {
        throw new GitExecError(
          "GIT_FAILED",
          `CHUNK_MANIFEST_CONFLICT: totalChunks mismatch (${existingManifest.totalChunks} vs ${input.totalChunks}).`,
        );
      }
      if (input.totalChunks <= input.chunkIndex) {
        throw new GitExecError(
          "GIT_INVALID_ARG",
          `totalChunks (${input.totalChunks}) must be > chunkIndex (${input.chunkIndex}).`,
        );
      }
      existingManifest.totalChunks = input.totalChunks;
    }

    if (existsSync(chunkPath)) {
      const existingHash = await sha256FileHex(chunkPath);
      if (existingHash === expectedHash) {
        if (!existingManifest.chunks[String(input.chunkIndex)]) {
          existingManifest.chunks[String(input.chunkIndex)] = {
            sha256: expectedHash,
            sizeBytes: payload.length,
          };
          existingManifest.updatedAtMs = Date.now();
          await atomicWriteFile(manifestPath, JSON.stringify(existingManifest), 0o600, { sync: false });
        }
        return {
          jobId: input.jobId,
          chunkIndex: input.chunkIndex,
          accepted: true,
          alreadyPresent: true,
          completedChunks: Object.keys(existingManifest.chunks).length,
          byteLength: payload.length,
          statusCode,
        };
      }
      const existingMeta = existingManifest.chunks[String(input.chunkIndex)];
      const canReplaceResizedTail =
        Boolean(input.allowTailResize) && existingMeta?.sizeBytes !== payload.length;
      if (!canReplaceResizedTail) {
        throw new GitExecError(
          "GIT_FAILED",
          `CHUNK_CONFLICT: chunk ${input.chunkIndex} already exists with a different digest.`,
        );
      }
    }

    const handle = await fs.open(partPath, "w", 0o600);
    try {
      await handle.writeFile(payload);
    } catch (err) {
      await handle.close().catch(() => undefined);
      await fs.rm(partPath, { force: true }).catch(() => undefined);
      throw err;
    }
    await handle.close();
    await fs.rename(partPath, chunkPath);

    existingManifest.chunks[String(input.chunkIndex)] = {
      sha256: expectedHash,
      sizeBytes: payload.length,
    };
    existingManifest.updatedAtMs = Date.now();
    await atomicWriteFile(manifestPath, JSON.stringify(existingManifest), 0o600, { sync: false });

    return {
      jobId: input.jobId,
      chunkIndex: input.chunkIndex,
      accepted: true,
      alreadyPresent: false,
      completedChunks: Object.keys(existingManifest.chunks).length,
      byteLength: payload.length,
      statusCode,
    };
  });
}
