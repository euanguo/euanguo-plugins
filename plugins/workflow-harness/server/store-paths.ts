/**
 * Shared store identities.
 *
 * Every file-backed scope keys a document by `(scope, id, projectKey)`. The id
 * grammar is the strict filename grammar (a dot may not appear, so `..` cannot
 * be spelled), and a project key may never name a directory outside its tier.
 */

/** File-backed ids: lowercase start, no dot, at most 48 characters. */
export const STORE_ID_PATTERN = /^[a-z][a-z0-9_-]{0,47}$/u;

const PROJECT_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u;

export function assertStoreId(
  id: string,
  pattern: RegExp,
  code: string,
): string {
  if (!pattern.test(id)) {
    throw new Error(`${code}: ${JSON.stringify(id)} must match ${String(pattern)}`);
  }
  return id;
}

export function assertProjectKey(projectKey: string | undefined): string {
  if (
    !projectKey ||
    !PROJECT_KEY_PATTERN.test(projectKey) ||
    projectKey.includes("..")
  ) {
    throw new Error(
      `INVALID_PROJECT_KEY: ${JSON.stringify(projectKey ?? null)} cannot name a project directory`,
    );
  }
  return projectKey;
}
