const GENERIC_FILENAMES = new Set(["theme", "index", "style", "styles", "shader", "main", "pack"]);
const GITHUB_SLUG_RE = /^[A-Za-z0-9_.-]+$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function humanizeSegment(raw: string): string | null {
  const decoded = (() => {
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  })();
  const stripped = decoded.replace(/\.(json|css|glsl|frag|txt)$/i, "").trim();
  if (!stripped || stripped.length < 2) return null;
  const cleaned = stripped.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, 48) : null;
}

export function derivePackNameHintFromPath(
  pathname: string,
  repoFallback?: string | null,
): string | null {
  const segments = pathname.split("/").filter(Boolean);
  const last = segments[segments.length - 1] ?? "";
  const baseNoExt = last.replace(/\.(json|css|glsl|frag|txt)$/i, "").toLowerCase();
  if (baseNoExt && !GENERIC_FILENAMES.has(baseNoExt)) {
    return humanizeSegment(last);
  }
  const parent = segments[segments.length - 2] ?? "";
  if (
    parent &&
    !["main", "master", "themes", "src", "dist", "blob", "raw"].includes(parent.toLowerCase())
  ) {
    return humanizeSegment(parent);
  }
  return repoFallback ? humanizeSegment(repoFallback) : humanizeSegment(last);
}

function hasUnsafeRawPathSequence(rawUrl: string): boolean {
  if (rawUrl.includes("\\") || CONTROL_CHAR_RE.test(rawUrl)) return true;
  if (/%2f|%5c|%252e/i.test(rawUrl)) return true;
  // Catch literal `..`, `.%2e`, `%2e.`, `%2e%2e`, and single-dot segments before URL normalization.
  const schemeEnd = rawUrl.indexOf("://");
  const pathStart = schemeEnd >= 0 ? rawUrl.indexOf("/", schemeEnd + 3) : -1;
  if (pathStart < 0) return false;
  const rawPath = rawUrl.slice(pathStart).split(/[?#]/)[0] ?? "";
  for (const part of rawPath.split("/")) {
    if (!part) continue;
    const lowered = part.toLowerCase();
    if (
      lowered === "." ||
      lowered === ".." ||
      lowered === "%2e" ||
      lowered === ".%2e" ||
      lowered === "%2e." ||
      lowered === "%2e%2e"
    ) {
      return true;
    }
  }
  return false;
}

function areSegmentsSafe(segments: readonly string[]): boolean {
  for (const seg of segments) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return false;
    }
    if (
      !decoded ||
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      CONTROL_CHAR_RE.test(decoded)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Safely rewrites GitHub web blob/raw URLs to `raw.githubusercontent.com` so users can paste
 * GitHub theme/shader links directly without hitting HTML pages or redirects.
 */
export function normalizeRemotePackUrl(rawUrl: string): {
  url: string;
  rewrittenFromGitHub: boolean;
  filenameHint: string | null;
} | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || hasUnsafeRawPathSequence(trimmed)) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;

  const segments = parsed.pathname.split("/").filter(Boolean);
  if (!areSegmentsSafe(segments)) return null;

  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (host === "github.com") {
    if (parsed.port && parsed.port !== "443") return null;
    if (segments.length >= 5 && (segments[2] === "blob" || segments[2] === "raw")) {
      const [owner, repo, , ref, ...rest] = segments as [
        string,
        string,
        string,
        string,
        ...string[],
      ];
      if (
        !GITHUB_SLUG_RE.test(owner) ||
        !GITHUB_SLUG_RE.test(repo) ||
        !ref ||
        rest.length === 0
      ) {
        return null;
      }
      const rawTarget = `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${rest.join("/")}`;
      return {
        url: rawTarget,
        rewrittenFromGitHub: true,
        filenameHint: derivePackNameHintFromPath(`/${rest.join("/")}`, repo),
      };
    }
  }

  const repoFallback =
    host === "raw.githubusercontent.com" && segments.length >= 2 ? segments[1]! : null;
  return {
    url: parsed.toString(),
    rewrittenFromGitHub: false,
    filenameHint: derivePackNameHintFromPath(parsed.pathname, repoFallback),
  };
}
