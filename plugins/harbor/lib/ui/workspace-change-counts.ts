import { useMemo } from "react";
import { experimental_useRpcKeyedQuery } from "@get-bb/plugin-sdk/app";
import type { WorkspaceChangeCount } from "@/lib/domain/workspace";
import { defineRpcContract } from "./standard-schema.ts";
import {
  isNonEmptyString,
  isPlainObject,
  standardSchema,
} from "./standard-schema.ts";

/**
 * Line counts for workspace rows and the active header button, read from `bb--git`.
 */
const GIT_PLUGIN_ID = "bb--git";
const MAX_KEYS = 200;

interface GitStatusRow {
  readonly outcome: string;
  readonly workspace?: {
    readonly allChanges: {
      readonly insertions: number;
      readonly deletions: number;
    };
  };
}

const keysInput = standardSchema<{ readonly keys: string[] }>((raw) => {
  if (!isPlainObject(raw) || !Array.isArray(raw.keys) || !raw.keys.every(isNonEmptyString)) {
    return { ok: false, message: "Expected non-empty string keys array." };
  }
  return { ok: true, value: { keys: raw.keys } };
});

function parseGitStatusRow(raw: unknown): GitStatusRow | null {
  if (!isPlainObject(raw) || typeof raw.outcome !== "string") return null;
  if (raw.workspace === undefined) return { outcome: raw.outcome };
  if (!isPlainObject(raw.workspace) || !isPlainObject(raw.workspace.allChanges)) return null;
  const { insertions, deletions } = raw.workspace.allChanges;
  if (typeof insertions !== "number" || typeof deletions !== "number") return null;
  return {
    outcome: raw.outcome,
    workspace: { allChanges: { insertions, deletions } },
  };
}

const gitReadContract = defineRpcContract({
  status: {
    input: keysInput,
    output: standardSchema<Record<string, GitStatusRow>>((raw) => {
      if (!isPlainObject(raw)) return { ok: false, message: "Expected git status map." };
      const out: Record<string, GitStatusRow> = {};
      for (const [k, v] of Object.entries(raw)) {
        if (k === "__proto__") continue;
        const row = parseGitStatusRow(v);
        if (row === null) return { ok: false, message: `Invalid git status row for ${k}.` };
        out[k] = row;
      }
      return { ok: true, value: out };
    }),
  },
});

export type { WorkspaceChangeCount } from "@/lib/domain/workspace";

export function useWorkspaceChanges(
  environmentId: string | null,
): WorkspaceChangeCount | null {
  const keys = environmentId === null ? [] : [environmentId];
  const query = experimental_useRpcKeyedQuery({
    pluginId: GIT_PLUGIN_ID,
    contract: gitReadContract,
    method: "status",
    keys,
    enabled: keys.length > 0,
  });
  if (environmentId === null) return null;
  const row = query.data?.[environmentId];
  if (row === undefined || row.outcome !== "available" || row.workspace === undefined) {
    return null;
  }
  return {
    insertions: row.workspace.allChanges.insertions,
    deletions: row.workspace.allChanges.deletions,
  };
}

export function useWorkspaceChangeCounts(
  environmentIds: readonly string[],
): ReadonlyMap<string, WorkspaceChangeCount> {
  const keys = environmentIds.slice(0, MAX_KEYS);
  const query = experimental_useRpcKeyedQuery({
    pluginId: GIT_PLUGIN_ID,
    contract: gitReadContract,
    method: "status",
    keys,
    enabled: keys.length > 0,
  });
  /**
   * One map per read, not one per render, so the memoized tree contexts retain
   * reference stability.
   */
  return useMemo(() => {
    const rows = new Map<string, WorkspaceChangeCount>();
    for (const [environmentId, row] of Object.entries(query.data ?? {})) {
      if (row.outcome !== "available" || row.workspace === undefined) continue;
      rows.set(environmentId, {
        insertions: row.workspace.allChanges.insertions,
        deletions: row.workspace.allChanges.deletions,
      });
    }
    return rows;
  }, [query.data]);
}

/** A workspace's counts: the first of its records the Git plugin answered for. */
export function changeCountFor(
  counts: ReadonlyMap<string, WorkspaceChangeCount>,
  environmentIds: readonly string[],
): WorkspaceChangeCount | null {
  for (const environmentId of environmentIds) {
    const count = counts.get(environmentId);
    if (count !== undefined) return count;
  }
  return null;
}
