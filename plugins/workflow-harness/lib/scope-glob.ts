/** Repository-relative glob matching for protected paths and commit allowlists. */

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
