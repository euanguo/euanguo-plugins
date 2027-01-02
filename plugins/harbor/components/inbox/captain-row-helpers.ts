/**
 * Pure drag-and-drop and micro-badge helpers for Harbor Captain sidebar rows.
 *
 * Kept free of React, SDK, and store imports so Node tests can import this
 * module directly with `--experimental-strip-types` and `thread-card.tsx` stays
 * well below the 900-line ceiling.
 */
import { MAX_CAPTAIN_ADOPT_BATCH } from "../../lib/domain/captain.ts";

export const CAPTAIN_CREW_DRAG_TYPE = "application/x-harbor-captain-crew";

export type CaptainDropZone = "before" | "adopt" | "after";

let activeCaptainDragSource: readonly string[] | null = null;

export function setActiveCaptainDragSource(ids: readonly string[] | null): void {
  activeCaptainDragSource = ids !== null && ids.length > 0 ? [...ids] : null;
}

export function getActiveCaptainDragSource(): readonly string[] | null {
  return activeCaptainDragSource;
}

export function clearActiveCaptainDragSource(): void {
  activeCaptainDragSource = null;
}

export function hasDataTransferType(
  types: ArrayLike<string> | null | undefined,
  expected: string,
): boolean {
  if (!types) return false;
  for (let i = 0; i < types.length; i += 1) {
    if (types[i] === expected) return true;
  }
  return false;
}

function uniqueThreadIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    if (typeof raw !== "string") continue;
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_CAPTAIN_ADOPT_BATCH) break;
  }
  return out;
}

export function encodeDraggedCaptainCrew(threadIds: readonly string[]): string {
  return JSON.stringify({ threadIds: uniqueThreadIds(threadIds) });
}

export function parseDraggedCaptainCrew(raw: string): string[] | null {
  if (raw.length === 0 || raw.length > 16_000) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const threadIds = (parsed as Record<string, unknown>).threadIds;
    if (!Array.isArray(threadIds)) return null;
    const cleaned = uniqueThreadIds(
      threadIds.filter((value): value is string => typeof value === "string"),
    );
    return cleaned.length > 0 ? cleaned : null;
  } catch {
    return null;
  }
}

/**
 * Splits a Captain row vertically into 25% top reorder (`before`), 50% center
 * adoption (`adopt`), and 25% bottom reorder (`after`). Non-Captain rows fall
 * back to the standard 50/50 reorder split.
 */
export function resolveCaptainDropZone(
  rect: { readonly top: number; readonly height: number },
  clientY: number,
  isCaptainTarget: boolean,
): CaptainDropZone {
  if (rect.height <= 0) {
    return isCaptainTarget ? "adopt" : "after";
  }
  const ratio = (clientY - rect.top) / rect.height;
  if (!isCaptainTarget) {
    return ratio >= 0.5 ? "after" : "before";
  }
  if (ratio < 0.25) return "before";
  if (ratio > 0.75) return "after";
  return "adopt";
}

/**
 * Resolves the Captain drop zone from the root card bounds rather than the
 * outer `<li>` (which expands to include nested child rows). Returns `null`
 * when hovering outside a Captain's root card so child rows never trigger
 * adoption.
 */
export function resolveCaptainCardDropZone(input: {
  readonly isCaptainTarget: boolean;
  readonly inRootCard: boolean;
  readonly rootCardRect: { readonly top: number; readonly height: number } | null;
  readonly rowRect: { readonly top: number; readonly height: number };
  readonly clientY: number;
}): CaptainDropZone | null {
  if (!input.isCaptainTarget) {
    return resolveCaptainDropZone(input.rowRect, input.clientY, false);
  }
  if (!input.inRootCard || input.rootCardRect === null) return null;
  return resolveCaptainDropZone(input.rootCardRect, input.clientY, true);
}

/**
 * Checks MIME type first so unrelated drags (plain text, files, host drags)
 * are never intercepted or suppressed by Captain row handlers.
 */
export function canAcceptCaptainDrop(
  types: ArrayLike<string> | null | undefined,
  isCaptainTarget: boolean,
  isSelfOrAlreadyMember: boolean,
): boolean {
  if (!isCaptainTarget || isSelfOrAlreadyMember) return false;
  return hasDataTransferType(types, CAPTAIN_CREW_DRAG_TYPE);
}

/** Resolves which eligible non-Captain, unassigned root thread IDs accompany a drag start. */
export function resolveCaptainDragIds(input: {
  readonly threadId: string;
  readonly selectionMode: boolean;
  readonly selectedRootIds: ReadonlySet<string>;
  readonly isCaptainThread: (threadId: string) => boolean;
  readonly isMemberThread?: (threadId: string) => boolean;
}): string[] {
  const isEligible = (id: string) =>
    !input.isCaptainThread(id) && !(input.isMemberThread?.(id) ?? false);
  if (input.selectionMode && input.selectedRootIds.has(input.threadId)) {
    return uniqueThreadIds([...input.selectedRootIds].filter(isEligible));
  }
  if (!isEligible(input.threadId)) return [];
  return [input.threadId];
}

export function formatCaptainRowBadgeLabel(target: {
  readonly state: string;
  readonly memberCount: number;
  readonly pendingCount: number;
}): string {
  if (target.state === "paused") return "Paused";
  if (target.pendingCount > 0) return `${target.pendingCount} needs you`;
  return `${target.memberCount} crew`;
}
