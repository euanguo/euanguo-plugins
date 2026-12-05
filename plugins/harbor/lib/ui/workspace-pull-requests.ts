import { useMemo } from "react";
import { experimental_useRpcKeyedQuery } from "@get-bb/plugin-sdk/app";
import {
  toPullRequestState,
  type WorkspacePullRequest,
} from "../domain/pull-request.ts";
import { defineRpcContract } from "./standard-schema.ts";
import {
  isNonEmptyString,
  isPlainObject,
  standardSchema,
} from "./standard-schema.ts";

/**
 * Pull requests, keyed by environment.
 *
 * The SDK retired its per-thread pull request hook. The GitHub PR Status
 * plugin owns the read now, and it answers one environment at a time, so the
 * sidebar reads every environment it draws in one keyed query and hands each
 * row the answer its workspace already owns.
 */
const GITHUB_PR_PLUGIN_ID = "bb--github-pr-status";
const MAX_KEYS = 200;

interface PullRequestRow {
  readonly outcome: string;
  readonly pullRequest?: {
    readonly number: number;
    readonly title: string;
    readonly state: string;
    readonly url: string;
    readonly attention: string;
  };
}

const keysInput = standardSchema<{ readonly keys: string[] }>((raw) => {
  if (!isPlainObject(raw) || !Array.isArray(raw.keys) || !raw.keys.every(isNonEmptyString)) {
    return { ok: false, message: "Expected non-empty string keys array." };
  }
  return { ok: true, value: { keys: raw.keys } };
});

function parsePullRequestRow(raw: unknown): PullRequestRow | null {
  if (!isPlainObject(raw) || typeof raw.outcome !== "string") return null;
  if (raw.pullRequest === undefined) return { outcome: raw.outcome };
  const pr = raw.pullRequest;
  if (
    !isPlainObject(pr) ||
    typeof pr.number !== "number" ||
    typeof pr.title !== "string" ||
    typeof pr.state !== "string" ||
    typeof pr.url !== "string" ||
    typeof pr.attention !== "string"
  ) {
    return null;
  }
  return {
    outcome: raw.outcome,
    pullRequest: {
      number: pr.number,
      title: pr.title,
      state: pr.state,
      url: pr.url,
      attention: pr.attention,
    },
  };
}

const pullRequestReadContract = defineRpcContract({
  pullRequests: {
    input: keysInput,
    output: standardSchema<Record<string, PullRequestRow>>((raw) => {
      if (!isPlainObject(raw)) return { ok: false, message: "Expected PR status map." };
      const out: Record<string, PullRequestRow> = {};
      for (const [k, v] of Object.entries(raw)) {
        if (k === "__proto__") continue;
        const row = parsePullRequestRow(v);
        if (row === null) return { ok: false, message: `Invalid PR status row for ${k}.` };
        out[k] = row;
      }
      return { ok: true, value: out };
    }),
  },
});

export function useWorkspacePullRequests(
  environmentIds: readonly string[],
): ReadonlyMap<string, WorkspacePullRequest> {
  const keys = environmentIds.slice(0, MAX_KEYS);
  const query = experimental_useRpcKeyedQuery({
    pluginId: GITHUB_PR_PLUGIN_ID,
    contract: pullRequestReadContract,
    method: "pullRequests",
    keys,
    enabled: keys.length > 0,
  });
  /**
   * One map per read, not one per render.
   *
   * This lands in the tree-row handlers bag, which is memoized so the rows can
   * keep their identity: a fresh Map every render would rebuild the bag every
   * render and undo that.
   */
  return useMemo(() => {
    const rows = new Map<string, WorkspacePullRequest>();
    for (const [environmentId, row] of Object.entries(query.data ?? {})) {
      if (row.outcome !== "available" || row.pullRequest === undefined) continue;
      const pullRequest = row.pullRequest;
      rows.set(environmentId, {
        number: pullRequest.number,
        title: pullRequest.title,
        state: toPullRequestState(pullRequest.state),
        url: pullRequest.url,
        attention: pullRequest.attention,
      });
    }
    return rows;
  }, [query.data]);
}
