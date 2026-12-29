import type { PolicyTier, ThrottleProfile } from "./types.ts";

/** Fast lane below 128 KiB is never throttled. */
export const FAST_LANE_BYTES = 128 * 1024;
/** Soft confirmation threshold for normal links (MiB). */
export const DEFAULT_WIRE_GUARD_MB = 20;
/** Soft confirmation threshold for metered cellular links (MiB). */
export const METERED_WIRE_GUARD_MB = 5;
/** Default per-file safety cap (MiB). */
export const DEFAULT_MAX_FILE_MB = 10;

export const MIB = 1024 * 1024;
export const BASE64_WIRE_OVERHEAD = 4 / 3;
export const PATCH_RATIO_THRESHOLD = 0.65;
export const LAN_RTT_THRESHOLD_MS = 15;
export const RTT_SPIKE_MULTIPLIER = 1.8;
export const DEFAULT_LAN_CHUNK_BYTES = 512 * 1024;
export const MAX_LAN_CHUNK_BYTES = 1024 * 1024;
export const DEFAULT_WAN_CHUNK_BYTES = 128 * 1024;
export const MAX_WAN_CHUNK_BYTES = 256 * 1024;
export const APPROVAL_SUMMARY_MAX_BYTES = 16 * 1024;
export const GANGWAY_REF_PREFIX = "refs/gangway";

export const DEFAULT_IGNORED_DIRS: readonly string[] = [
  ".git",
  "node_modules",
  ".pnpm-store",
  ".venv",
  "venv",
  "target",
  ".next",
  "DerivedData",
  "__pycache__",
  ".turbo",
  ".cache",
  "dist",
];

export const DEFAULT_IGNORE_GLOBS: readonly string[] = [
  ".git/**",
  "**/node_modules/**",
  "**/.pnpm-store/**",
  "**/.venv/**",
  "**/venv/**",
  "**/target/**",
  "**/.next/**",
  "**/DerivedData/**",
  "**/__pycache__/**",
  "**/*.log",
  "**/.DS_Store",
];

const SAFE_ENV_TEMPLATE_PATTERN = /^\.env(\.[a-z0-9_-]+)*\.(example|sample)$/i;
const SECRET_BASENAME_PATTERNS: readonly RegExp[] = [
  /^\.env(\..+)?$/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /^id_rsa([._-].*)?$/i,
  /^id_ed25519([._-].*)?$/i,
  /^\.npmrc$/i,
  /^\.pypirc$/i,
  /^credentials([._-].*)?\.json$/i,
];

const AWS_DIR_PATTERN = /(^|\/)\.aws(\/|$)/i;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const WINDOWS_DRIVE_PATTERN = /^[a-zA-Z]:([\\/]|$)/;
const REF_INVALID_CHAR_PATTERN = /[\u0000-\u0020\u007f~^:?*[\\]/g;
const ALREADY_COMPRESSED_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".ico",
  ".mp4",
  ".mov",
  ".mkv",
  ".webm",
  ".mp3",
  ".m4a",
  ".aac",
  ".ogg",
  ".flac",
  ".zip",
  ".gz",
  ".tgz",
  ".bz2",
  ".xz",
  ".zst",
  ".7z",
  ".rar",
  ".woff2",
  ".pdf",
]);

function normalizeRemotePath(rawPath: string): string | null {
  const cleaned = rawPath
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
  return cleaned.length > 0 ? cleaned.toLowerCase() : null;
}

/**
 * Single authoritative, strictly idempotent remote URL normalizer shared by
 * Host probing and Server topology matching.
 *
 * Canonical form: `<lowercase-host>[:non-default-port]/<lowercase-path-without-.git>`.
 * Local `file://` URLs and filesystem paths return `null` so distinct machines'
 * local paths never collide or falsely pair.
 */
export function normalizeRemoteUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^file:\/\//i.test(trimmed) || trimmed.startsWith("/")) {
    return null;
  }

  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  if (!hasScheme) {
    // Already-normalized form with explicit numeric port: host:port/owner/repo
    const canonPortMatch = /^([a-zA-Z0-9.-]+|\[[^\]]+\]):(\d+)\/(.+)$/.exec(trimmed);
    if (canonPortMatch) {
      const host = canonPortMatch[1]!.toLowerCase();
      const port = canonPortMatch[2]!;
      const repoPath = normalizeRemotePath(canonPortMatch[3]!);
      return repoPath ? `${host}:${port}/${repoPath}`.slice(0, 1024) : null;
    }

    // SCP-style SSH remote: [user@]host:owner/repo[.git]
    const scpMatch = /^(?:[^@/\s]+@)?([a-zA-Z0-9.-]+|\[[^\]]+\]):([^\s/].*)$/.exec(trimmed);
    if (scpMatch) {
      const host = scpMatch[1]!.toLowerCase();
      const repoPath = normalizeRemotePath(scpMatch[2]!);
      return repoPath ? `${host}/${repoPath}`.slice(0, 1024) : null;
    }

    // Already-normalized form without port: host/owner/repo
    const canonMatch = /^([a-zA-Z0-9.-]+|\[[^\]]+\])\/(.+)$/.exec(trimmed);
    if (canonMatch) {
      const host = canonMatch[1]!.toLowerCase();
      const repoPath = normalizeRemotePath(canonMatch[2]!);
      return repoPath ? `${host}/${repoPath}`.slice(0, 1024) : null;
    }
    return null;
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
    ((protocol === "ssh:" || protocol === "git+ssh:") && parsed.port === "22") ||
    (protocol === "https:" && parsed.port === "443") ||
    (protocol === "http:" && parsed.port === "80") ||
    (protocol === "git:" && parsed.port === "9418");

  const authority = isDefaultPort ? host : `${host}:${parsed.port}`;
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    decodedPath = parsed.pathname;
  }
  const repoPath = normalizeRemotePath(decodedPath);
  if (!repoPath) return null;
  return `${authority}/${repoPath}`.slice(0, 1024);
}

/** Returns true for file extensions that are already compressed binary formats. */
export function isAlreadyCompressedPath(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  const dotIdx = lower.lastIndexOf(".");
  if (dotIdx < 0) return false;
  return ALREADY_COMPRESSED_EXTENSIONS.has(lower.slice(dotIdx));
}

export type NormalizedRelativePathResult =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly reason: string };

/**
 * Normalize a repo-relative path to NFC POSIX form and reject traversal,
 * absolute paths, drive prefixes, and NUL/control bytes.
 */
export function normalizeRelativePosixPath(
  inputPath: string,
): NormalizedRelativePathResult {
  if (typeof inputPath !== "string" || inputPath.length === 0) {
    return { ok: false, reason: "Path must be a non-empty string." };
  }
  if (CONTROL_CHAR_PATTERN.test(inputPath)) {
    return { ok: false, reason: "Path contains control or NUL characters." };
  }
  if (WINDOWS_DRIVE_PATTERN.test(inputPath)) {
    return { ok: false, reason: "Absolute drive-letter paths are not allowed." };
  }
  if (inputPath.startsWith("/") || inputPath.startsWith("\\\\")) {
    return { ok: false, reason: "Absolute paths are not allowed." };
  }

  const slashPath = inputPath.normalize("NFC").replace(/\\/g, "/");
  const rawSegments = slashPath.split("/");
  const cleanSegments: string[] = [];

  for (const seg of rawSegments) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      return { ok: false, reason: "Parent directory traversal (..) is not allowed." };
    }
    cleanSegments.push(seg);
  }

  if (cleanSegments.length === 0) {
    return { ok: false, reason: "Path resolves to empty relative path." };
  }

  return { ok: true, path: cleanSegments.join("/") };
}

function escapeRegexLiteral(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compileSimpleGlob(glob: string): RegExp {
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

/**
 * Returns true if the repo-relative path hits default ignored directories or
 * any supplied ignore glob.
 */
export function isIgnoredPath(
  relPath: string,
  extraGlobs: readonly string[] = [],
): boolean {
  const normalized = normalizeRelativePosixPath(relPath);
  if (!normalized.ok) return true;
  const segments = normalized.path.split("/");
  for (const seg of segments) {
    if (DEFAULT_IGNORED_DIRS.includes(seg)) return true;
  }
  for (const glob of extraGlobs) {
    const trimmed = glob.trim();
    if (!trimmed) continue;
    if (compileSimpleGlob(trimmed).test(normalized.path)) return true;
  }
  return false;
}

/**
 * Identifies secret/credential files excluded from agent transfers by default.
 * Explicitly allows `.env.example` and `.env.sample` templates.
 */
export function isSecretPath(relPath: string): boolean {
  const normalized = normalizeRelativePosixPath(relPath);
  if (!normalized.ok) return true;
  const posix = normalized.path;
  if (AWS_DIR_PATTERN.test(posix)) return true;

  const lastSlash = posix.lastIndexOf("/");
  const baseName = lastSlash >= 0 ? posix.slice(lastSlash + 1) : posix;

  if (SAFE_ENV_TEMPLATE_PATTERN.test(baseName)) {
    return false;
  }
  return SECRET_BASENAME_PATTERNS.some((pattern) => pattern.test(baseName));
}

function normalizeAbsoluteRoot(rawPath: string): string | null {
  if (typeof rawPath !== "string" || rawPath.length === 0) return null;
  if (CONTROL_CHAR_PATTERN.test(rawPath)) return null;
  const replaced = rawPath.normalize("NFC").replace(/\\/g, "/");
  const isPosixAbs = replaced.startsWith("/");
  const isWinAbs = WINDOWS_DRIVE_PATTERN.test(replaced);
  if (!isPosixAbs && !isWinAbs) return null;

  const prefix = isWinAbs ? replaced.slice(0, 2).toLowerCase() : "";
  const rest = isWinAbs ? replaced.slice(2) : replaced;
  const segments = rest.split("/");
  const resolved: string[] = [];
  for (const seg of segments) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") return null;
    resolved.push(seg);
  }
  if (isWinAbs) {
    return `${prefix}/${resolved.join("/")}`;
  }
  return `/${resolved.join("/")}`;
}

/**
 * Verifies `targetPath` is strictly located within one of `allowedRoots`.
 * Pure lexical check; host callers MUST also `fs.realpathSync` existing parents
 * to defend against symlink escapes.
 */
export function isPathWithinAllowedRoots(
  targetPath: string,
  allowedRoots: readonly string[],
): boolean {
  const normalizedTarget = normalizeAbsoluteRoot(targetPath);
  if (!normalizedTarget) return false;

  for (const rawRoot of allowedRoots) {
    const normalizedRoot = normalizeAbsoluteRoot(rawRoot.trim());
    if (!normalizedRoot) continue;
    if (normalizedRoot === "/" || /^[a-z]:\/$/.test(normalizedRoot)) {
      if (normalizedTarget.startsWith(normalizedRoot)) return true;
      continue;
    }
    if (
      normalizedTarget === normalizedRoot ||
      normalizedTarget.startsWith(`${normalizedRoot}/`)
    ) {
      return true;
    }
  }
  return false;
}

function collapseRefToken(raw: string): string {
  return raw
    .normalize("NFC")
    .replace(REF_INVALID_CHAR_PATTERN, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/@\{/g, "-")
    .replace(/\/{2,}/g, "/")
    .split("/")
    .map((segment) =>
      segment
        .replace(/^\.+/, "")
        .replace(/\.+$/, "")
        .replace(/\.lock$/i, "-lock")
        .replace(/^-+/, "")
        .replace(/-+$/, ""),
    )
    .filter((segment) => segment.length > 0 && segment !== "." && segment !== "..")
    .join("/");
}

/** Sanitize a host identifier for safe use in `refs/gangway/<hostId>/...`. */
export function sanitizeHostSegment(hostId: string): string {
  const cleaned = collapseRefToken(hostId).replace(/\//g, "-");
  const safe = cleaned.slice(0, 64).replace(/\.+$/, "").replace(/-+$/, "");
  return safe.length > 0 ? safe : "unknown-host";
}

/**
 * Sanitize a branch name for `refs/gangway/<hostId>/<branch>`, mapping
 * detached HEAD (`null`, `""`, or `"HEAD"`) to `detached/<shortSha>`.
 */
export function sanitizeRefSegment(
  branch: string | null | undefined,
  shortSha: string,
): string {
  const cleanSha = shortSha
    .trim()
    .toLowerCase()
    .replace(/[^a-f0-9]/g, "")
    .slice(0, 12);
  const shaSegment = cleanSha.length >= 7 ? cleanSha : "0000000";

  const trimmed = (branch ?? "").trim();
  if (!trimmed || trimmed === "HEAD" || trimmed === "(HEAD detached)") {
    return `detached/${shaSegment}`;
  }

  const withoutPrefix = trimmed.replace(/^refs\/heads\//, "");
  const cleaned = collapseRefToken(withoutPrefix).slice(0, 120);
  return cleaned.length > 0 ? cleaned : `detached/${shaSegment}`;
}

/** Compose a safe `refs/gangway/<hostId>/<safeBranchOrDetached>` reference name. */
export function buildGangwayRef(
  hostId: string,
  branch: string | null | undefined,
  shortSha: string,
): string {
  return `${GANGWAY_REF_PREFIX}/${sanitizeHostSegment(hostId)}/${sanitizeRefSegment(branch, shortSha)}`;
}

/** Check `git check-ref-format`-compatible invariants for Gangway refs. */
export function isValidGangwayRef(ref: string): boolean {
  if (!ref.startsWith(`${GANGWAY_REF_PREFIX}/`)) return false;
  if (CONTROL_CHAR_PATTERN.test(ref)) return false;
  if (ref.includes("..") || ref.includes("@{") || ref.includes("//")) return false;
  if (ref.endsWith("/") || ref.endsWith(".") || ref.endsWith(".lock")) return false;
  if (/[\s~^:?*[\\]/.test(ref)) return false;

  const segments = ref.split("/");
  if (segments.length < 4) return false;
  for (const seg of segments) {
    if (seg.length === 0 || seg.startsWith(".") || seg.endsWith(".") || seg.endsWith(".lock")) {
      return false;
    }
  }
  return true;
}

/** Estimate wire bytes including Base64 RPC framing overhead and optional double-hop relay. */
export function estimateWireBytes(
  rawBytes: number,
  options: {
    readonly encoded?: boolean;
    readonly doubleHop?: boolean;
    readonly overheadMultiplier?: number;
  } = {},
): number {
  const safeRaw = Math.max(0, Math.floor(rawBytes));
  if (safeRaw === 0) return 0;
  const multiplier = options.overheadMultiplier ?? BASE64_WIRE_OVERHEAD;
  const singleLeg = options.encoded ? safeRaw : Math.ceil(safeRaw * multiplier);
  return options.doubleHop ? singleLeg * 2 : singleLeg;
}

export function getWireGuardBytes(
  profile: ThrottleProfile,
  customGuardMb: number = DEFAULT_WIRE_GUARD_MB,
  customMeteredMb: number = METERED_WIRE_GUARD_MB,
): number {
  const mb =
    profile === "metered-cellular"
      ? Math.max(1, customMeteredMb)
      : Math.max(1, customGuardMb);
  return Math.floor(mb * MIB);
}

export function classifyPolicyTier(input: {
  readonly isReadOnly: boolean;
  readonly directOverwrite?: boolean;
  readonly includesSecrets?: boolean;
  readonly estimatedWireBytes: number;
  readonly wireGuardBytes: number;
  readonly outsideAllowedRoots?: boolean;
}): {
  readonly tier: PolicyTier;
  readonly requiresHumanUiOnly: boolean;
  readonly reasons: readonly string[];
} {
  if (input.isReadOnly) {
    return { tier: "tier0_readonly", requiresHumanUiOnly: false, reasons: [] };
  }

  const reasons: string[] = [];
  let requiresHumanUiOnly = false;

  if (input.directOverwrite) {
    reasons.push("Direct working-tree overwrite requires explicit human confirmation.");
    requiresHumanUiOnly = true;
  }
  if (input.includesSecrets) {
    reasons.push("Secret or credential files are restricted to human UI/CLI transfers.");
    requiresHumanUiOnly = true;
  }
  if (input.outsideAllowedRoots) {
    reasons.push("Target path is outside configured allowedCloneRoots.");
    requiresHumanUiOnly = true;
  }
  if (input.estimatedWireBytes > input.wireGuardBytes) {
    reasons.push(
      `Estimated wire transfer (${input.estimatedWireBytes} B) exceeds wire guard (${input.wireGuardBytes} B).`,
    );
  }

  return {
    tier: reasons.length > 0 ? "tier2_approval" : "tier1_isolated",
    requiresHumanUiOnly,
    reasons,
  };
}
