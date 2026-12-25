import { createHash } from "node:crypto";
import path from "node:path";
import { experimental_BbHttpError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { retryIdempotentSdkRead } from "../loopback-retry.ts";

export interface FilePortReadResult {
  readonly path: string;
  readonly content: string;
  readonly sha256: string;
}

export type FilePortWriteResult =
  | {
      readonly outcome: "written";
      readonly sha256: string;
      readonly sizeBytes: number;
    }
  | {
      readonly outcome: "conflict";
      readonly currentSha256: string | null;
    };

export interface FilePortListEntry {
  readonly kind: "file" | "directory";
  readonly name: string;
  readonly path: string;
}

export interface StewardFilePort {
  read(args: {
    readonly hostId?: string | null;
    readonly rootPath: string;
    readonly relPath: string;
    readonly signal?: AbortSignal;
  }): Promise<FilePortReadResult | null>;
  write(args: {
    readonly hostId?: string | null;
    readonly rootPath: string;
    readonly relPath: string;
    readonly content: string;
    readonly expectedSha256?: string | null;
    readonly createParents?: boolean;
  }): Promise<FilePortWriteResult>;
  listPaths(args: {
    readonly hostId?: string | null;
    readonly rootPath: string;
    readonly subDir?: string;
    readonly includeFiles: boolean;
    readonly includeDirectories: boolean;
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }): Promise<FilePortListEntry[]>;
  mkdir(args: {
    readonly hostId?: string | null;
    readonly rootPath: string;
    readonly relPath: string;
    readonly recursive?: boolean;
  }): Promise<void>;
  remove(args: {
    readonly hostId?: string | null;
    readonly rootPath: string;
    readonly relPath: string;
    readonly recursive?: boolean;
  }): Promise<void>;
}

export function computeUtf8Sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function normalizeSubDir(subDir?: string): string {
  if (!subDir) return "";
  const cleaned = path.posix
    .normalize(subDir.replace(/\\/g, "/"))
    .replace(/^\/+|\/+$/g, "");
  return cleaned === "." ? "" : cleaned;
}

function joinRootAndRel(rootPath: string, relPath: string): string {
  const cleanRel = relPath.replace(/^\/+/, "");
  return cleanRel ? path.posix.join(rootPath, cleanRel) : rootPath;
}

function toRelativePosix(rootPath: string, candidatePath: string): string {
  const normalizedRoot = path.posix.normalize(rootPath).replace(/\/+$/, "");
  const normalizedCandidate = path.posix.normalize(candidatePath);
  if (normalizedCandidate === normalizedRoot) return "";
  if (normalizedCandidate.startsWith(`${normalizedRoot}/`)) {
    return normalizedCandidate.slice(normalizedRoot.length + 1);
  }
  return normalizedCandidate.replace(/^\/+/, "");
}

function normalizeListedPath(
  rootPath: string,
  scanPath: string,
  cleanSub: string,
  entryPath: string,
  entryRootPath?: string,
): string {
  const posixEntry = entryPath.replace(/\\/g, "/");
  const normalizedRoot = path.posix.normalize(rootPath).replace(/\/+$/, "");
  if (path.posix.isAbsolute(posixEntry)) {
    return toRelativePosix(normalizedRoot, posixEntry);
  }
  const cleanEntry = posixEntry.replace(/^\.\//, "").replace(/^\/+/, "");
  if (!cleanEntry) return "";

  if (entryRootPath) {
    const normalizedEntryRoot = path.posix
      .normalize(entryRootPath.replace(/\\/g, "/"))
      .replace(/\/+$/, "");
    if (
      normalizedEntryRoot === normalizedRoot ||
      normalizedEntryRoot.startsWith(`${normalizedRoot}/`)
    ) {
      return toRelativePosix(
        normalizedRoot,
        path.posix.join(normalizedEntryRoot, cleanEntry),
      );
    }
  }

  if (cleanSub) {
    if (cleanEntry === cleanSub || cleanEntry.startsWith(`${cleanSub}/`)) {
      return path.posix.normalize(cleanEntry);
    }
    return toRelativePosix(normalizedRoot, path.posix.join(scanPath, cleanEntry));
  }
  return path.posix.normalize(cleanEntry);
}

const NON_FILE_NOT_FOUND_CODES: ReadonlySet<string> = new Set([
  "host_not_found",
  "project_not_found",
  "environment_not_found",
  "thread_not_found",
]);

const NON_FILE_NOT_FOUND_MESSAGE_RE =
  /\b(?:host|project|environment|thread)\b.*\bnot found\b/i;

export function isNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as {
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
    name?: unknown;
    message?: unknown;
  };
  const code = typeof record.code === "string" ? record.code : null;
  if (code && NON_FILE_NOT_FOUND_CODES.has(code)) {
    return false;
  }
  if (code === "ENOENT" || code === "not_found" || code === "file_not_found") {
    return true;
  }
  const status =
    typeof record.status === "number"
      ? record.status
      : typeof record.statusCode === "number"
        ? record.statusCode
        : null;
  const isHttpError =
    error instanceof experimental_BbHttpError || record.name === "BbHttpError";
  if (isHttpError && status === 404) {
    if (
      typeof record.message === "string" &&
      NON_FILE_NOT_FOUND_MESSAGE_RE.test(record.message)
    ) {
      return false;
    }
    return true;
  }
  if (
    status === 404 &&
    typeof record.message === "string" &&
    !NON_FILE_NOT_FOUND_MESSAGE_RE.test(record.message)
  ) {
    return true;
  }
  return false;
}

export function createSdkFilePort(
  files: BbPluginApi["sdk"]["files"],
  options?: { readonly disposeSignal?: AbortSignal },
): StewardFilePort {
  return {
    async read({ hostId, rootPath, relPath, signal }) {
      const target = joinRootAndRel(rootPath, relPath);
      try {
        const result = await retryIdempotentSdkRead(
          () =>
            files.read({
              ...(hostId ? { hostId } : {}),
              rootPath,
              path: target,
              ...(signal ? { signal } : {}),
            }),
          { callerSignal: signal, disposeSignal: options?.disposeSignal },
        );
        const content =
          result.contentEncoding === "base64"
            ? Buffer.from(result.content, "base64").toString("utf8")
            : result.content;
        return {
          path: relPath,
          content,
          sha256: result.sha256,
        };
      } catch (error) {
        if (isNotFoundError(error)) return null;
        throw error;
      }
    },

    async write({ hostId, rootPath, relPath, content, expectedSha256, createParents = true }) {
      const target = joinRootAndRel(rootPath, relPath);
      const result = await files.write({
        ...(hostId ? { hostId } : {}),
        rootPath,
        path: target,
        content,
        contentEncoding: "utf8",
        createParents,
        ...(expectedSha256 !== undefined ? { expectedSha256 } : {}),
      });
      if (result.outcome === "conflict") {
        return {
          outcome: "conflict",
          currentSha256: result.currentSha256,
        };
      }
      return {
        outcome: "written",
        sha256: result.sha256,
        sizeBytes: result.sizeBytes,
      };
    },

    async listPaths({ hostId, rootPath, subDir, includeFiles, includeDirectories, limit = 200, signal }) {
      const cleanSub = normalizeSubDir(subDir);
      const scanPath = cleanSub ? joinRootAndRel(rootPath, cleanSub) : rootPath;
      try {
        const result = await retryIdempotentSdkRead(
          () =>
            files.listPaths({
              ...(hostId ? { hostId } : {}),
              path: scanPath,
              includeFiles,
              includeDirectories,
              includeHidden: false,
              limit,
              ...(signal ? { signal } : {}),
            }),
          { callerSignal: signal, disposeSignal: options?.disposeSignal },
        );
        return result.paths
          .map((entry) => ({
            kind: entry.kind,
            name: entry.name,
            path: normalizeListedPath(
              rootPath,
              scanPath,
              cleanSub,
              entry.path,
              entry.rootPath,
            ),
          }))
          .filter((entry) => entry.path.length > 0);
      } catch (error) {
        if (isNotFoundError(error)) return [];
        throw error;
      }
    },

    async mkdir({ hostId, rootPath, relPath, recursive = true }) {
      await files.mkdir({
        ...(hostId ? { hostId } : {}),
        rootPath,
        path: joinRootAndRel(rootPath, relPath),
        recursive,
      });
    },

    async remove({ hostId, rootPath, relPath, recursive = false }) {
      try {
        await files.remove({
          ...(hostId ? { hostId } : {}),
          rootPath,
          path: joinRootAndRel(rootPath, relPath),
          recursive,
        });
      } catch (error) {
        if (isNotFoundError(error)) return;
        throw error;
      }
    },
  };
}

/** Deterministic in-memory `StewardFilePort` supporting host-scoped namespaces and SHA-256 CAS checks. */
export function createInMemoryFilePort(): StewardFilePort & {
  dump(hostId: string | null | undefined, rootPath: string): Record<string, string>;
} {
  const store = new Map<string, { content: string; sha256: string }>();
  const dirs = new Set<string>();

  const keyOf = (hostId: string | null | undefined, rootPath: string, relPath: string): string => {
    const cleanHost = hostId ?? "local";
    const cleanRoot = path.posix.normalize(rootPath).replace(/\/+$/, "");
    const cleanRel = path.posix.normalize(relPath).replace(/^\/+/, "");
    return `${cleanHost}::${cleanRoot}::${cleanRel}`;
  };

  return {
    async read({ hostId, rootPath, relPath }) {
      const entry = store.get(keyOf(hostId, rootPath, relPath));
      if (!entry) return null;
      return { path: relPath, content: entry.content, sha256: entry.sha256 };
    },

    async write({ hostId, rootPath, relPath, content, expectedSha256 }) {
      const key = keyOf(hostId, rootPath, relPath);
      const current = store.get(key) ?? null;
      if (expectedSha256 !== undefined) {
        const currentSha = current?.sha256 ?? null;
        if (expectedSha256 !== currentSha) {
          return { outcome: "conflict", currentSha256: currentSha };
        }
      }
      const sha256 = computeUtf8Sha256(content);
      store.set(key, { content, sha256 });
      return {
        outcome: "written",
        sha256,
        sizeBytes: Buffer.byteLength(content, "utf8"),
      };
    },

    async listPaths({ hostId, rootPath, subDir, includeFiles, includeDirectories, limit = 200 }) {
      const cleanHost = hostId ?? "local";
      const cleanRoot = path.posix.normalize(rootPath).replace(/\/+$/, "");
      const prefix = `${cleanHost}::${cleanRoot}::`;
      const cleanSub = normalizeSubDir(subDir);
      const relPrefix = cleanSub ? `${cleanSub}/` : "";
      const seen = new Map<string, FilePortListEntry>();

      if (includeFiles) {
        for (const key of store.keys()) {
          if (!key.startsWith(prefix)) continue;
          const rel = key.slice(prefix.length);
          if (relPrefix && !rel.startsWith(relPrefix)) continue;
          seen.set(`f:${rel}`, {
            kind: "file",
            name: path.posix.basename(rel),
            path: rel,
          });
        }
      }
      if (includeDirectories) {
        for (const dirKey of dirs) {
          if (!dirKey.startsWith(prefix)) continue;
          const rel = dirKey.slice(prefix.length);
          if (relPrefix && !rel.startsWith(relPrefix)) continue;
          seen.set(`d:${rel}`, {
            kind: "directory",
            name: path.posix.basename(rel),
            path: rel,
          });
        }
        if (relPrefix) {
          for (const key of store.keys()) {
            if (!key.startsWith(prefix)) continue;
            const rel = key.slice(prefix.length);
            if (!rel.startsWith(relPrefix)) continue;
            const rest = rel.slice(relPrefix.length);
            const slashIdx = rest.indexOf("/");
            if (slashIdx > 0) {
              const childDir = `${relPrefix}${rest.slice(0, slashIdx)}`;
              seen.set(`d:${childDir}`, {
                kind: "directory",
                name: path.posix.basename(childDir),
                path: childDir,
              });
            }
          }
        }
      }
      return [...seen.values()].sort((a, b) => a.path.localeCompare(b.path)).slice(0, limit);
    },

    async mkdir({ hostId, rootPath, relPath }) {
      dirs.add(keyOf(hostId, rootPath, relPath));
    },

    async remove({ hostId, rootPath, relPath, recursive = false }) {
      const target = keyOf(hostId, rootPath, relPath);
      store.delete(target);
      dirs.delete(target);
      if (recursive) {
        const dirPrefix = `${target}/`;
        for (const key of [...store.keys()]) {
          if (key.startsWith(dirPrefix)) store.delete(key);
        }
        for (const dirKey of [...dirs]) {
          if (dirKey.startsWith(dirPrefix)) dirs.delete(dirKey);
        }
      }
    },

    dump(hostId, rootPath) {
      const cleanHost = hostId ?? "local";
      const cleanRoot = path.posix.normalize(rootPath).replace(/\/+$/, "");
      const prefix = `${cleanHost}::${cleanRoot}::`;
      const out: Record<string, string> = {};
      for (const [key, entry] of store.entries()) {
        if (!key.startsWith(prefix)) continue;
        out[key.slice(prefix.length)] = entry.content;
      }
      return out;
    },
  };
}
