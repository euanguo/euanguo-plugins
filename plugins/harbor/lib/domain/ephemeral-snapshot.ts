/**
 * Pure classification for ephemeral read-only review snapshot directories
 * created by Belay or Workflow Harness. Zero `zod` and zero `node:*` imports
 * so domain, server, and browser UI share one rule safely.
 */

import { normalizeWorkspacePath } from "./workspace-key.ts";

const EPHEMERAL_REVIEW_SNAPSHOT_PATTERNS = [
  /(?:^|\/)\.belay-workspaces\/[^/]+\/review-snapshots\/rvr_[a-zA-Z0-9_-]+$/u,
  /(?:^|\/)\.wh-workspaces\/[^/]+\/review-snapshots\/rev_[a-zA-Z0-9_-]+$/u,
  /(?:^|\/)bb-workflow-harness\/[^/]+\/review-snapshots\/rev_[a-zA-Z0-9_-]+$/u,
] as const;

export function isEphemeralReviewSnapshotPath(
  path: string | null | undefined,
): boolean {
  const normalized = normalizeWorkspacePath(path);
  if (
    normalized === null ||
    normalized === "/" ||
    normalized.split("/").includes("..")
  ) {
    return false;
  }
  return EPHEMERAL_REVIEW_SNAPSHOT_PATTERNS.some((pattern) =>
    pattern.test(normalized),
  );
}
