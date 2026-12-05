import type { ProjectThreadGroup } from "./inbox.ts";
import { applyStoredRankOrder, spliceReorder, validOrderId } from "./manual-order.ts";

export const MAX_ORDERED_PROJECTS = 100;

export type ProjectMoveResult =
  | { ok: true; order: string[] }
  | { ok: false; reason: "incomplete-order" | "invalid-id" | "missing-project" | "same-project" };

export function applyProjectOrder(
  groups: readonly ProjectThreadGroup[],
  storedProjectIds: readonly string[],
): ProjectThreadGroup[] {
  if (!validOrder(storedProjectIds)) return [...groups];
  return applyStoredRankOrder(groups, storedProjectIds, (group) => group.project.id);
}

export function moveProject({
  projectIds,
  sourceProjectId,
  targetProjectId,
  position,
}: {
  projectIds: readonly string[];
  sourceProjectId: string;
  targetProjectId: string;
  position: "before" | "after";
}): ProjectMoveResult {
  if (![sourceProjectId, targetProjectId].every(validOrderId)) {
    return { ok: false, reason: "invalid-id" };
  }
  if (sourceProjectId === targetProjectId) {
    return { ok: false, reason: "same-project" };
  }
  if (!validOrder(projectIds)) return { ok: false, reason: "incomplete-order" };
  if (!projectIds.includes(sourceProjectId) || !projectIds.includes(targetProjectId)) {
    return { ok: false, reason: "missing-project" };
  }
  return { ok: true, order: spliceReorder(projectIds, sourceProjectId, targetProjectId, position) };
}

export function keyboardProjectMove(
  projectIds: readonly string[],
  sourceProjectId: string,
  delta: -1 | 1,
): ProjectMoveResult {
  const index = projectIds.indexOf(sourceProjectId);
  if (index < 0) return { ok: false, reason: "missing-project" };
  const targetProjectId = projectIds[index + delta];
  if (targetProjectId === undefined) return { ok: false, reason: "missing-project" };
  return moveProject({
    projectIds,
    sourceProjectId,
    targetProjectId,
    position: delta < 0 ? "before" : "after",
  });
}

function validOrder(value: readonly unknown[]): value is readonly string[] {
  return (
    value.length <= MAX_ORDERED_PROJECTS &&
    value.every((id): id is string => typeof id === "string" && validOrderId(id)) &&
    new Set(value).size === value.length
  );
}
