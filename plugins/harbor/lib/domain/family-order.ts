import type { ThreadFamily } from "./inbox.ts";
import { applyStoredRankOrder, spliceReorder, validOrderId } from "./manual-order.ts";

export const MAX_ORDER_ROOTS = 500;

export type FamilyOrderState = Readonly<Record<string, readonly string[]>>;

export type FamilyMoveResult =
  | { ok: true; order: string[] }
  | {
      ok: false;
      reason:
        | "cross-project"
        | "incomplete-order"
        | "invalid-id"
        | "missing-root"
        | "pinned-boundary"
        | "same-root";
    };

export function applyFamilyOrder(
  families: readonly ThreadFamily[],
  storedRootIds: readonly string[] | undefined,
): ThreadFamily[] {
  if (storedRootIds === undefined || !validExactOrder(storedRootIds)) {
    return [...families];
  }
  const indexMap = new Map(families.map((f, i) => [f, i]));
  const sortPart = (part: readonly ThreadFamily[]) =>
    applyStoredRankOrder(
      part,
      storedRootIds,
      (f) => f.root.id,
      (f) => indexMap.get(f) ?? 0,
    );
  const pinned = families.filter((family) => family.root.isPinned);
  const unpinned = families.filter((family) => !family.root.isPinned);
  return [...sortPart(pinned), ...sortPart(unpinned)];
}

export function moveProjectFamily({
  projectId,
  sourceProjectId,
  targetProjectId,
  rootIds,
  pinnedRootIds,
  sourceRootId,
  targetRootId,
  position,
}: {
  projectId: string;
  sourceProjectId: string;
  targetProjectId: string;
  rootIds: readonly string[];
  pinnedRootIds: readonly string[];
  sourceRootId: string;
  targetRootId: string;
  position: "before" | "after";
}): FamilyMoveResult {
  if (sourceProjectId !== projectId || targetProjectId !== projectId) {
    return { ok: false, reason: "cross-project" };
  }
  if (![projectId, sourceRootId, targetRootId].every(validOrderId)) {
    return { ok: false, reason: "invalid-id" };
  }
  if (sourceRootId === targetRootId) return { ok: false, reason: "same-root" };
  if (!validExactOrder(rootIds) || !validPinnedPartition(rootIds, pinnedRootIds)) {
    return { ok: false, reason: "incomplete-order" };
  }
  if (!rootIds.includes(sourceRootId) || !rootIds.includes(targetRootId)) {
    return { ok: false, reason: "missing-root" };
  }
  const pinned = new Set(pinnedRootIds);
  if (pinned.has(sourceRootId) !== pinned.has(targetRootId)) {
    return { ok: false, reason: "pinned-boundary" };
  }
  return { ok: true, order: spliceReorder(rootIds, sourceRootId, targetRootId, position) };
}

export function keyboardFamilyMove(
  projectId: string,
  rootIds: readonly string[],
  pinnedRootIds: readonly string[],
  sourceRootId: string,
  delta: -1 | 1,
): FamilyMoveResult {
  const sourceIndex = rootIds.indexOf(sourceRootId);
  if (sourceIndex < 0) return { ok: false, reason: "missing-root" };
  const targetRootId = rootIds[sourceIndex + delta];
  if (targetRootId === undefined) return { ok: false, reason: "missing-root" };
  return moveProjectFamily({
    projectId,
    sourceProjectId: projectId,
    targetProjectId: projectId,
    rootIds,
    pinnedRootIds,
    sourceRootId,
    targetRootId,
    position: delta < 0 ? "before" : "after",
  });
}

function validExactOrder(ids: readonly string[]): boolean {
  return (
    ids.length <= MAX_ORDER_ROOTS && ids.every(validOrderId) && new Set(ids).size === ids.length
  );
}

function validPinnedPartition(
  rootIds: readonly string[],
  pinnedRootIds: readonly string[],
): boolean {
  if (!validExactOrder(pinnedRootIds)) return false;
  const pinned = new Set(pinnedRootIds);
  if (pinnedRootIds.some((id) => !rootIds.includes(id))) return false;
  return rootIds.every((id, index) => index < pinnedRootIds.length === pinned.has(id));
}
