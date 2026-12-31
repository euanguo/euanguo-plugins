/**
 * What the workspaces view decides about a workspace row.
 *
 * In this mode the sidebar stops at the workspace and the header carries the
 * conversations, so a row has to answer, from the threads under it, the
 * questions a thread row answered by being itself: which conversation a click
 * opens, what a project draws below its workspaces, and which glyph leads a
 * row. Each answer is a pure function here, so the rows only draw.
 *
 * Pins are not one of them. A pin is on a conversation, and this mode draws
 * none, so a pin never moves a workspace row: it stays under its project.
 */

import type { ThreadFamily } from "./inbox.ts";
import type { StatusRollup } from "./rollup.ts";
import { resolveLandingThreadId } from "./workspace-family-view.ts";
import type { Workspace } from "./workspace-index.ts";

export type WorkspaceOpenTarget =
  | { readonly kind: "thread"; readonly threadId: string }
  | { readonly kind: "new-chat" };

export type WorkspaceNewThreadAction =
  | { readonly kind: "open-environment"; readonly environmentId: string }
  | { readonly kind: "activate-orphan" }
  | { readonly kind: "seed-workspace" }
  | { readonly kind: "unavailable" };

/**
 * How a workspace row starts a new conversation.
 *
 * A concrete environment is the strongest launch target. An unseen worktree
 * activates first so bb can adopt the directory. A feature member can already
 * have a host path without a bb environment yet; in that state the composer is
 * the right destination and the first spawn registers the environment.
 */
export function workspaceNewThreadAction(
  ref: Pick<
    Workspace,
    "canonicalEnvironmentId" | "unseen" | "path" | "hostId"
  >,
): WorkspaceNewThreadAction {
  if (ref.canonicalEnvironmentId !== null) {
    return {
      kind: "open-environment",
      environmentId: ref.canonicalEnvironmentId,
    };
  }
  if (ref.path === null || ref.hostId === null) {
    return { kind: "unavailable" };
  }
  return ref.unseen ? { kind: "activate-orphan" } : { kind: "seed-workspace" };
}

/**
 * The conversation a click on a workspace row opens.
 *
 * Shares the same landing priority as the breadcrumb switcher and closing the
 * Untitled composer tab: failed -> needs-you -> valid remembered conversation
 * -> working -> newest visible root (matching the header strip's `created-desc`
 * front slot). A workspace with nothing in it opens a new conversation.
 */
export function workspaceOpenTarget(input: {
  readonly rollup: StatusRollup;
  readonly families: readonly ThreadFamily[];
  readonly lastActiveThreadId: string | null;
}): WorkspaceOpenTarget {
  const threadId = resolveLandingThreadId({
    families: input.families,
    lastActiveThreadId: input.lastActiveThreadId,
    rollup: input.rollup,
  });
  return threadId === null ? { kind: "new-chat" } : { kind: "thread", threadId };
}

export const WORKSPACE_GLYPH_KINDS = ["status", "pull-request", "type"] as const;
export type WorkspaceGlyphKind = (typeof WORKSPACE_GLYPH_KINDS)[number];

/**
 * The glyph's priority: what the threads are doing, then the pull request, then
 * what kind of directory it is. A failure or a raised hand must never hide
 * behind a decorative icon, and the pull request outranks the type because it
 * is news about this workspace's work.
 */
export function workspaceGlyphKind(input: {
  readonly rollupKind: string;
  readonly hasPullRequest: boolean;
  readonly showStatus?: boolean;
}): WorkspaceGlyphKind {
  if (
    input.showStatus !== false &&
    (input.rollupKind === "failed" ||
      input.rollupKind === "needs-you" ||
      input.rollupKind === "working" ||
      input.rollupKind === "unread")
  ) {
    return "status";
  }
  return input.hasPullRequest ? "pull-request" : "type";
}

/** Whether a two-line workspace card has any metadata to display on line 2. */
export function hasWorkspaceCardSecondLine(input: {
  readonly showBranchDetail: boolean;
  readonly showConflict: boolean;
  readonly showHost: boolean;
  readonly showThreadCount: boolean;
  readonly showPullRequest: boolean;
  readonly showDiff: boolean;
  readonly showLastActive: boolean;
}): boolean {
  return (
    input.showBranchDetail ||
    input.showConflict ||
    input.showHost ||
    input.showThreadCount ||
    input.showPullRequest ||
    input.showDiff ||
    input.showLastActive
  );
}

/** Which directory icon a workspace draws when nothing outranks it. */
export type WorkspaceTypeIcon =
  | "Folder"
  | "GitBranch"
  | "FolderGit"
  | "MessageSquare"
  | "Bot";

export function workspaceTypeIcon(
  ref: Pick<Workspace, "kind" | "featureId" | "parentKey"> & {
    readonly label?: string;
  },
): WorkspaceTypeIcon {
  if (ref.kind === "personal") {
    return ref.label === "Bots" ? "Bot" : "MessageSquare";
  }
  if (ref.featureId !== null && ref.parentKey === null) return "FolderGit";
  if (ref.kind === "project-checkout") return "Folder";
  return "GitBranch";
}
