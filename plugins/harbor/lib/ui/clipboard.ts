/**
 * Copying, with a result the caller can trust.
 *
 * Delegates to BB's host/desktop/browser clipboard bridge via
 * `experimental_copyToClipboard`, returning whether anything was written.
 */

import { experimental_copyToClipboard } from "@get-bb/plugin-sdk/app";

export const SIDEBAR_ANNOUNCEMENT_EVENT = "harbor:announcement";

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (text.length === 0) return false;
  return experimental_copyToClipboard({ text });
}

/**
 * Announce a message to the sidebar's live region.
 *
 * The rows live several levels below the surface that owns the region, and
 * threading a callback through every level would make the tree's props about
 * feedback rather than about the tree. One window event keeps the announcement
 * where the region is and the work where the row is.
 *
 * Named for the sidebar rather than for copying, because copying is not the only
 * row action with an outcome to report: a rename that the host refuses has the
 * same problem and the same answer.
 */
export function announceToSidebar(message: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(SIDEBAR_ANNOUNCEMENT_EVENT, { detail: message }),
  );
}

/**
 * Copy one value and announce the outcome. `label` names the thing in the
 * message, so "Thread ID copied" and "Thread link copied" stay distinct.
 */
export async function copyWithAnnouncement(
  text: string,
  label: string,
): Promise<boolean> {
  const copied = await copyTextToClipboard(text);
  announceToSidebar(copied ? `${label} copied` : `${label} could not be copied`);
  return copied;
}
