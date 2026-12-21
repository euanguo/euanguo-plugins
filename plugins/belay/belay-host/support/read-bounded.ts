import { createHash } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import path from "node:path";
import type { ReadBoundedTextFileInput, ReadBoundedTextFileResult } from "../../belay-core/ports/index.ts";

const DEFAULT_MAX_BYTES = 16_384;
const MAX_BOUNDED_TEXT_BYTES = 16_384;
const MAX_SOURCE_TEXT_BYTES = 262_144;
const DEFAULT_ALLOWED_EXTENSIONS = [".md", ".txt", ".markdown"] as const;
const SOURCE_TEXT_EXTENSIONS = [
  ".md",
  ".txt",
  ".markdown",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".jsonc",
  ".yml",
  ".yaml",
  ".toml",
  ".css",
  ".scss",
  ".less",
  ".html",
  ".htm",
  ".vue",
  ".svelte",
  ".py",
  ".rb",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".kts",
  ".c",
  ".h",
  ".cc",
  ".cpp",
  ".hpp",
  ".cs",
  ".php",
  ".sh",
  ".bash",
  ".zsh",
  ".sql",
  ".graphql",
  ".gql",
  ".xml",
  ".ini",
  ".cfg",
  ".conf",
  ".proto",
  ".swift",
  ".scala",
  ".lua",
  ".dart",
  ".lock",
] as const;
const O_NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0;
const O_NONBLOCK = fsConstants.O_NONBLOCK ?? 0;

const SENSITIVE_NAME_PATTERNS = [
  /\.pem$/iu,
  /\.key$/iu,
  /^id_rsa/iu,
  /^id_ed25519/iu,
  /credentials/iu,
  /secret/iu,
] as const;

function fail(code: string, message: string): never {
  const error = new Error(`${code}: ${message}`);
  (error as Error & { code?: string }).code = code;
  throw error;
}

function getErrnoCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function normalizeRelPath(relPath: string): string[] {
  if (typeof relPath !== "string" || relPath.length === 0) {
    fail("INVALID_PATH", "relPath must be a non-empty POSIX path");
  }
  if (relPath.startsWith("/") || path.isAbsolute(relPath)) {
    fail("INVALID_PATH", "absolute paths are not allowed");
  }
  if (relPath.includes("\\")) {
    fail("INVALID_PATH", "backslash paths are not allowed");
  }
  if (relPath.includes("\0")) {
    fail("INVALID_PATH", "NUL bytes are not allowed in paths");
  }
  if (/^[A-Za-z]:/u.test(relPath)) {
    fail("INVALID_PATH", "Windows drive-letter paths are not allowed");
  }
  const segments = relPath.split("/");
  for (const segment of segments) {
    if (segment.length === 0) {
      fail("INVALID_PATH", "empty path segments are not allowed");
    }
    if (segment === "..") {
      fail("INVALID_PATH", "'..' path segments are not allowed");
    }
    if (segment.startsWith(".")) {
      fail("UNSAFE_PATH", "hidden or dot-prefixed path segments are not allowed");
    }
  }
  return segments;
}

function assertAllowedExtension(
  basename: string,
  allowedExtensions: readonly string[] | undefined,
): void {
  const allowed = (allowedExtensions ?? DEFAULT_ALLOWED_EXTENSIONS).map((ext) =>
    ext.trim().toLowerCase(),
  );
  if (allowed.length === 0 || allowed.some((ext) => !ext.startsWith(".") || ext.length < 2)) {
    fail("INVALID_INPUT", "allowedExtensions must be dot-prefixed extensions");
  }
  const lower = basename.toLowerCase();
  if (SENSITIVE_NAME_PATTERNS.some((pattern) => pattern.test(lower))) {
    fail("UNSAFE_PATH", "sensitive file names are not allowed");
  }
  const matched = allowed.some((ext) => lower.endsWith(ext));
  if (!matched) {
    fail("INVALID_EXTENSION", `extension not in allowlist (${allowed.join(", ")})`);
  }
}

function assertNoSymlinkAncestors(realRepo: string, segments: readonly string[]): string {
  let current = realRepo;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (segment === undefined) continue;
    current = path.join(current, segment);
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(current);
    } catch (err) {
      const code = getErrnoCode(err);
      if (code === "ENOENT") {
        fail("FILE_NOT_FOUND", `file not found: ${segments.join("/")}`);
      }
      throw err;
    }
    if (stat.isSymbolicLink()) {
      fail("NOT_REGULAR_FILE", "path must not traverse or be a symlink");
    }
    const isLeaf = index === segments.length - 1;
    if (!isLeaf && !stat.isDirectory()) {
      fail("NOT_REGULAR_FILE", "path ancestor is not a directory");
    }
  }
  return current;
}

function utf8SafeSlice(buf: Buffer, maxBytes: number): Buffer {
  if (buf.length <= maxBytes) return buf;
  let end = maxBytes;
  let lead = end - 1;
  while (lead >= 0) {
    const byte = buf[lead];
    if (byte === undefined || (byte & 0xc0) !== 0x80) break;
    lead -= 1;
  }
  if (lead < 0) return buf.subarray(0, 0);
  const leadByte = buf[lead] ?? 0;
  let need = 1;
  if ((leadByte & 0x80) === 0) need = 1;
  else if ((leadByte & 0xe0) === 0xc0) need = 2;
  else if ((leadByte & 0xf0) === 0xe0) need = 3;
  else if ((leadByte & 0xf8) === 0xf0) need = 4;
  if (lead + need > end) {
    end = lead;
  }
  return buf.subarray(0, end);
}

/**
 * Reads a bounded UTF-8 text file strictly inside `repoPath` with POSIX path
 * hardening, extension allowlisting, symlink/FIFO rejection, and safe truncation.
 */
export function readBoundedTextFile(input: ReadBoundedTextFileInput): ReadBoundedTextFileResult {
  const allowSourceText = input.allowSourceText === true;
  const maxAllowedBytes = allowSourceText ? MAX_SOURCE_TEXT_BYTES : MAX_BOUNDED_TEXT_BYTES;
  const maxBytes = input.maxBytes ?? DEFAULT_MAX_BYTES;
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > maxAllowedBytes) {
    fail("INVALID_MAX_BYTES", `maxBytes must be an integer between 1 and ${maxAllowedBytes}`);
  }
  const segments = normalizeRelPath(input.relPath);
  const basename = segments[segments.length - 1] ?? "";
  const allowedExtensions =
    input.allowedExtensions ??
    (allowSourceText ? SOURCE_TEXT_EXTENSIONS : DEFAULT_ALLOWED_EXTENSIONS);
  assertAllowedExtension(basename, allowedExtensions);

  let realRepo: string;
  try {
    realRepo = realpathSync(input.repoPath);
  } catch {
    fail("FILE_NOT_FOUND", `repository root not found: ${input.repoPath}`);
  }
  const absPath = assertNoSymlinkAncestors(realRepo, segments);
  const relativeCheck = path.relative(realRepo, absPath);
  if (
    relativeCheck.length === 0 ||
    relativeCheck.startsWith("..") ||
    path.isAbsolute(relativeCheck)
  ) {
    fail("PATH_ESCAPE", "resolved path escapes repository root");
  }

  let fd: number;
  try {
    fd = openSync(absPath, fsConstants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch (err) {
    const code = getErrnoCode(err);
    if (code === "ELOOP") {
      fail("NOT_REGULAR_FILE", "path must not be a symlink");
    }
    if (code === "ENOENT") {
      fail("FILE_NOT_FOUND", `file not found: ${input.relPath}`);
    }
    fail("READ_FAILED", `unable to open file: ${input.relPath}`);
  }

  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) {
      fail("NOT_REGULAR_FILE", "path must resolve to a regular file");
    }
    const buffer = Buffer.allocUnsafe(maxBytes + 1);
    let totalRead = 0;
    while (totalRead < buffer.length) {
      const n = readSync(fd, buffer, totalRead, buffer.length - totalRead, null);
      if (n === 0) break;
      totalRead += n;
    }
    const rawRead = buffer.subarray(0, totalRead);
    if (rawRead.includes(0)) {
      fail("BINARY_FILE", "binary files containing NUL bytes are not allowed");
    }
    const truncated = totalRead > maxBytes;
    const bounded = truncated ? utf8SafeSlice(rawRead, maxBytes) : rawRead;
    const content = bounded.toString("utf8");
    return {
      content,
      truncated,
      bytes: bounded.length,
      totalBytes: stat.size,
      contentSha256: createHash("sha256").update(bounded).digest("hex"),
    };
  } finally {
    closeSync(fd);
  }
}
