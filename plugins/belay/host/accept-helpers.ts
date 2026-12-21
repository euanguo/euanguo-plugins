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
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { AcceptBenchmarkReportSchema } from "../belay-core/domain/index.ts";
import { runGit } from "../belay-host/git/run-git.ts";
import { isInsideRoot, resolveNativeRealPath } from "../belay-host/support/fs-safe.ts";

export const MAX_RECEIPT_BYTES = 256 * 1024;
const HASH_CHUNK_BYTES = 64 * 1024;
const O_NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0;
const O_NONBLOCK = fsConstants.O_NONBLOCK ?? 0;

export class AcceptError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = "AcceptError";
    this.code = code;
  }
}

const AcceptReportSchema = z.strictObject({
  controlPassed: z.boolean(),
  checks: z.record(z.string().trim().min(1).max(120), z.boolean()),
  benchmark: AcceptBenchmarkReportSchema.optional(),
});

export type AcceptReport = z.infer<typeof AcceptReportSchema>;

function getErrnoCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function assertNoSymlinkInRepoPath(realRepo: string, absPath: string, label: string): string {
  const lexRel = path.relative(realRepo, absPath);
  if (lexRel.startsWith("..") || path.isAbsolute(lexRel)) {
    throw new AcceptError("INVALID_ARTIFACT_PATH", `${label} escapes repository root`);
  }
  const parts = lexRel.split(path.sep).filter((part) => part.length > 0 && part !== ".");
  let current = realRepo;
  let existingDeepest = realRepo;
  const missingParts: string[] = [];
  for (const part of parts) {
    current = path.join(current, part);
    if (missingParts.length > 0) {
      missingParts.push(part);
      continue;
    }
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) {
        throw new AcceptError(
          "INVALID_ARTIFACT_PATH",
          `${label} must not be or traverse a symlink`,
        );
      }
      existingDeepest = current;
    } catch (err) {
      if (getErrnoCode(err) !== "ENOENT") throw err;
      missingParts.push(part);
    }
  }
  const realDeepest = realpathSync(existingDeepest);
  const canonical = missingParts.length > 0 ? path.join(realDeepest, ...missingParts) : realDeepest;
  if (!isInsideRoot(realRepo, canonical)) {
    throw new AcceptError("INVALID_ARTIFACT_PATH", `${label} escapes repository root`);
  }
  return canonical;
}

export async function assertNotTrackedAndCheckIgnored(
  repoPath: string,
  rawPath: string,
  label: string,
): Promise<{ readonly absPath: string; readonly ignoredRel: string | null }> {
  const realRepo = realpathSync(repoPath);
  const candidate = path.resolve(realRepo, rawPath);
  if (!isInsideRoot(realRepo, candidate)) {
    throw new AcceptError("INVALID_ARTIFACT_PATH", `${label} escapes repository root`);
  }
  const canonical = assertNoSymlinkInRepoPath(realRepo, candidate, label);
  const relPath = path.relative(realRepo, canonical).replaceAll("\\", "/");
  if (relPath.length === 0) {
    throw new AcceptError("INVALID_ARTIFACT_PATH", `${label} cannot point to repository root`);
  }
  const nocase = process.platform === "darwin" || process.platform === "win32";
  const relCmp = nocase ? relPath.toLowerCase() : relPath;
  if (
    relCmp === ".git" ||
    relCmp.startsWith(".git/") ||
    relCmp === ".belay" ||
    relCmp.startsWith(".belay/")
  ) {
    throw new AcceptError(
      "INVALID_ARTIFACT_PATH",
      `${label} '${relPath}' must not reference .git or .belay metadata paths`,
    );
  }
  const tracked = await runGit({
    cwd: realRepo,
    subcommand: "ls-files",
    args: ["--error-unmatch", "--", relPath],
    allowNonZeroExit: true,
  });
  if (tracked.exitCode === 0) {
    throw new AcceptError(
      "INVALID_ARTIFACT_PATH",
      `${label} '${relPath}' must not be a tracked source file`,
    );
  }
  const ignoreCaseRes = await runGit({
    cwd: realRepo,
    subcommand: "config",
    args: ["--get", "core.ignorecase"],
    allowNonZeroExit: true,
  });
  if (ignoreCaseRes.exitCode === 0 && ignoreCaseRes.stdout.trim().toLowerCase() === "true") {
    const allTrackedRes = await runGit({
      cwd: realRepo,
      subcommand: "ls-files",
      args: ["-z", "--"],
    });
    const relLower = relPath.toLowerCase();
    for (const entry of allTrackedRes.stdout.split("\0")) {
      if (entry.length > 0 && entry.replaceAll("\\", "/").toLowerCase() === relLower) {
        throw new AcceptError(
          "INVALID_ARTIFACT_PATH",
          `${label} '${relPath}' conflicts with tracked file '${entry}' on case-insensitive filesystem`,
        );
      }
    }
  }
  const ignored = await runGit({
    cwd: realRepo,
    subcommand: "check-ignore",
    args: ["-q", "--", relPath],
    allowNonZeroExit: true,
  });
  return { absPath: canonical, ignoredRel: ignored.exitCode === 0 ? relPath : null };
}

function rebaseKnownPrefix(
  absPath: string,
  knownRoots: readonly string[],
): { readonly base: string; readonly tailParts: string[] } {
  const nocase = process.platform === "darwin" || process.platform === "win32";
  const cmp = (value: string) => (nocase ? value.toLowerCase() : value);
  const absCmp = cmp(absPath);

  for (const rawRoot of [...knownRoots, tmpdir()]) {
    const resolvedInput = path.resolve(rawRoot);
    let realRoot: string;
    try {
      realRoot = resolveNativeRealPath(resolvedInput);
    } catch {
      continue;
    }
    for (const prefix of [resolvedInput, realRoot]) {
      const prefixCmp = cmp(prefix);
      const withSep = prefix.endsWith(path.sep) ? prefixCmp : `${prefixCmp}${path.sep}`;
      if (absCmp === prefixCmp) return { base: realRoot, tailParts: [] };
      if (absCmp.startsWith(withSep)) {
        const rel = absPath.slice(prefix.endsWith(path.sep) ? prefix.length : prefix.length + 1);
        return {
          base: realRoot,
          tailParts: rel.split(path.sep).filter((p) => p.length > 0 && p !== "."),
        };
      }
    }
  }

  if (process.platform === "darwin") {
    for (const sysPrefix of ["/var", "/tmp", "/etc"]) {
      const privateTarget = `/private${sysPrefix}`;
      if (absPath === sysPrefix || absPath.startsWith(`${sysPrefix}/`)) {
        try {
          if (lstatSync(sysPrefix).isSymbolicLink() && realpathSync(sysPrefix) === privateTarget) {
            const rel = absPath.slice(sysPrefix.length).replace(/^\/+/u, "");
            return {
              base: privateTarget,
              tailParts: rel.split(path.sep).filter((p) => p.length > 0 && p !== "."),
            };
          }
        } catch {
          /* fall through */
        }
      }
    }
  }

  const root = path.parse(absPath).root;
  return {
    base: root,
    tailParts: absPath
      .slice(root.length)
      .split(path.sep)
      .filter((p) => p.length > 0 && p !== "."),
  };
}

function assertNoSymlinkParents(
  filePath: string,
  code: string,
  label: string,
  knownRoots: readonly string[] = [],
): string {
  const absPath = path.resolve(filePath);
  const { base, tailParts } = rebaseKnownPrefix(absPath, knownRoots);
  let current = base;
  for (const part of tailParts) {
    current = path.join(current, part);
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(current);
    } catch {
      throw new AcceptError(code, `${label} not found: ${filePath}`);
    }
    if (stat.isSymbolicLink()) {
      throw new AcceptError(code, `${label} must not be or traverse a symlink: ${filePath}`);
    }
  }
  return current;
}

function openRegularNoFollow(filePath: string, code: string, label: string): number {
  let fd: number;
  try {
    fd = openSync(filePath, fsConstants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch (err) {
    if (getErrnoCode(err) === "ELOOP") {
      throw new AcceptError(code, `${label} must be a regular non-symlink file: ${filePath}`);
    }
    throw new AcceptError(code, `${label} not found: ${filePath}`);
  }
  try {
    if (!fstatSync(fd).isFile()) {
      throw new AcceptError(code, `${label} must be a regular non-symlink file: ${filePath}`);
    }
    return fd;
  } catch (err) {
    closeSync(fd);
    throw err;
  }
}

export function readRegularFileNoFollow(
  filePath: string,
  code: string,
  label: string,
  maxBytes: number,
  knownRoots: readonly string[] = [],
): string {
  const canonical = assertNoSymlinkParents(filePath, code, label, knownRoots);
  const fd = openRegularNoFollow(canonical, code, label);
  const sizeCode = code === "RECEIPT_NOT_FOUND" ? "RECEIPT_TOO_LARGE" : code;
  try {
    const stat = fstatSync(fd);
    if (stat.size > maxBytes) {
      throw new AcceptError(
        sizeCode,
        `${label} exceeds maximum allowed size (${maxBytes} bytes): ${filePath}`,
      );
    }
    const buf = Buffer.allocUnsafe(Math.min(maxBytes + 1, Math.max(1, stat.size + 1)));
    let total = 0;
    while (total < buf.length) {
      const n = readSync(fd, buf, total, buf.length - total, null);
      if (n === 0) break;
      total += n;
    }
    if (total > maxBytes) {
      throw new AcceptError(
        sizeCode,
        `${label} exceeds maximum allowed size (${maxBytes} bytes): ${filePath}`,
      );
    }
    return buf.subarray(0, total).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

export function hashRegularFileNoFollow(
  filePath: string,
  code: string,
  label: string,
  knownRoots: readonly string[] = [],
): string {
  const canonical = assertNoSymlinkParents(filePath, code, label, knownRoots);
  const fd = openRegularNoFollow(canonical, code, label);
  const hash = createHash("sha256");
  const buf = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
  try {
    while (true) {
      const bytesRead = readSync(fd, buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      hash.update(buf.subarray(0, bytesRead));
    }
    return hash.digest("hex");
  } finally {
    closeSync(fd);
  }
}

export function parseAcceptReport(
  reportPath: string | undefined,
  stdout: string,
  knownRoots: readonly string[] = [],
): AcceptReport {
  let rawText: string;
  if (reportPath !== undefined) {
    rawText = readRegularFileNoFollow(
      reportPath,
      "MALFORMED_ACCEPT_OUTPUT",
      "Report file",
      MAX_RECEIPT_BYTES,
      knownRoots,
    );
  } else {
    const lines = stdout
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const lastLine = lines[lines.length - 1];
    if (lastLine === undefined) {
      throw new AcceptError("MALFORMED_ACCEPT_OUTPUT", "Producer produced no JSON output line");
    }
    rawText = lastLine;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new AcceptError("MALFORMED_ACCEPT_OUTPUT", `Invalid JSON acceptance report: ${detail}`);
  }
  const validated = AcceptReportSchema.safeParse(parsedJson);
  if (!validated.success) {
    throw new AcceptError(
      "MALFORMED_ACCEPT_OUTPUT",
      "Acceptance report must match { controlPassed: boolean, checks: Record<string, boolean>, benchmark?: object }",
    );
  }
  return validated.data;
}
