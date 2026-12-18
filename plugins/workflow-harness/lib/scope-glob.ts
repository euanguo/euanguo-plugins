/**
 * Repository-relative glob reasoning.
 *
 * Scopes describe what a node may touch inside a checkout. The policy layer
 * must answer two questions without ever reading a filesystem:
 *
 *  1. does a declared scope cover a protected path (a redline violation)?
 *  2. can two scopes that may run concurrently touch the same file?
 *
 * The second answer is deliberately conservative: when two patterns *might*
 * overlap, they do. Only statically disjoint directory prefixes are treated as
 * safe, which is the property `scoped_inplace` relies on.
 */

const UNIVERSAL_PATTERNS: ReadonlySet<string> = new Set([
  "*",
  "**",
  "**/*",
  "",
]);

export function normalizeScopePattern(pattern: string): string {
  let value = pattern.trim().replace(/\\/gu, "/");
  while (value.startsWith("./")) value = value.slice(2);
  const segments = value.split("/").filter((segment) => segment !== "");
  return segments.join("/");
}

/** Relative, non-empty, and unable to escape the repository root. */
export function isSafeRepoScopePattern(pattern: string): boolean {
  const value = normalizeScopePattern(pattern);
  if (value.length === 0) return false;
  if (value.startsWith("/")) return false;
  if (/^[A-Za-z]:/u.test(value)) return false;
  if (value.includes("\u0000")) return false;
  return !value.split("/").some((segment) => segment === "..");
}

function escapeRegExpChar(char: string): string {
  return /[.*+?^${}()|[\]\\]/u.test(char) ? `\\${char}` : char;
}

function globToRegExpSource(glob: string): string {
  let source = "";
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === "*") {
      if (glob[index + 1] === "*") {
        index += 1;
        if (glob[index + 1] === "/") {
          index += 1;
          source += "(?:.*/)?";
        } else {
          source += ".*";
        }
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else if (char !== undefined) {
      source += escapeRegExpChar(char);
    }
  }
  return source;
}

/** Match a repository-relative path against `*`, `**`, and `?` globs. */
export function globMatches(glob: string, path: string): boolean {
  const pattern = normalizeScopePattern(glob);
  const candidate = normalizeScopePattern(path);
  if (pattern === candidate) return true;
  const source = globToRegExpSource(pattern);
  try {
    return new RegExp(`^${source}$`, "u").test(candidate);
  } catch {
    return true;
  }
}

interface PatternIntro {
  readonly exact: boolean;
  /** Static directory prefix before the first wildcard; `""` is the repo root. */
  readonly prefix: string;
}

function introspectPattern(pattern: string): PatternIntro {
  const wildcard = pattern.search(/[*?]/u);
  if (wildcard === -1) return { exact: true, prefix: pattern };
  const head = pattern.slice(0, wildcard);
  const slash = head.lastIndexOf("/");
  return {
    exact: false,
    prefix: slash === -1 ? "" : head.slice(0, slash),
  };
}

/**
 * Conservative overlap test for two repository-relative patterns.
 *
 * Exact paths are checked with the real glob matcher; two globs overlap when
 * their static prefixes are equal, nested, or rooted at the repository root.
 */
export function scopesPotentiallyOverlap(
  left: string,
  right: string,
): boolean {
  const a = normalizeScopePattern(left);
  const b = normalizeScopePattern(right);
  if (UNIVERSAL_PATTERNS.has(a) || UNIVERSAL_PATTERNS.has(b)) return true;

  const introA = introspectPattern(a);
  const introB = introspectPattern(b);

  if (introA.exact && introB.exact) return a === b;
  if (introA.exact) return globMatches(b, a);
  if (introB.exact) return globMatches(a, b);

  if (introA.prefix.length === 0 || introB.prefix.length === 0) return true;
  if (introA.prefix === introB.prefix) return true;
  return (
    introA.prefix.startsWith(`${introB.prefix}/`) ||
    introB.prefix.startsWith(`${introA.prefix}/`)
  );
}

/** A declared scope may not touch any protected path. */
export function scopeOverlapsProtectedGlob(
  scope: string,
  protectedGlob: string,
): boolean {
  return scopesPotentiallyOverlap(scope, protectedGlob);
}

export function scopeOverlapsAny(
  scope: string,
  others: readonly string[],
): boolean {
  return others.some((other) => scopesPotentiallyOverlap(scope, other));
}

/** First protected glob a scope touches, or `null` when the scope is clean. */
export function firstProtectedGlobOverlap(
  scopes: readonly string[],
  protectedGlobs: readonly string[],
): { readonly scope: string; readonly protectedGlob: string } | null {
  for (const scope of scopes) {
    for (const protectedGlob of protectedGlobs) {
      if (scopeOverlapsProtectedGlob(scope, protectedGlob)) {
        return { scope, protectedGlob };
      }
    }
  }
  return null;
}

/** First overlapping pair across two scope lists, or `null` when disjoint. */
export function firstScopeOverlap(
  left: readonly string[],
  right: readonly string[],
): { readonly left: string; readonly right: string } | null {
  for (const a of left) {
    for (const b of right) {
      if (scopesPotentiallyOverlap(a, b)) return { left: a, right: b };
    }
  }
  return null;
}

/** First overlapping pair inside one scope list (fan-out sibling items). */
export function firstInternalScopeOverlap(
  scopes: readonly string[],
): { readonly left: string; readonly right: string } | null {
  for (let i = 0; i < scopes.length; i += 1) {
    for (let j = i + 1; j < scopes.length; j += 1) {
      const a = scopes[i];
      const b = scopes[j];
      if (a === undefined || b === undefined) continue;
      if (scopesPotentiallyOverlap(a, b)) return { left: a, right: b };
    }
  }
  return null;
}
