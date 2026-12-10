/**
 * Thread tidying action executor used by `harbor_sidebar_organize`.
 *
 * Executes settle, snooze, pin, and rename via Harbor's batch actions so
 * multi-thread cleanups run concurrently with coalesced sidebar publishes.
 */

import type { AgentToolDeps } from "./actions.ts";
import { quoteName } from "./instructions.ts";

export type ThreadOrganizeAction =
  | "thread_settle"
  | "thread_snooze"
  | "thread_pin"
  | "thread_rename";

export interface ThreadOrganizeInput {
  readonly action: ThreadOrganizeAction;
  readonly thread_id?: string;
  readonly thread_ids?: readonly string[];
  readonly renames?: readonly { readonly id: string; readonly name: string }[];
  readonly settled: boolean;
  readonly until?: string | null;
  readonly pinned: boolean;
  readonly title?: string;
}

const targetIds = (
  threadIds: readonly string[] | undefined,
  callerId: string,
): readonly string[] => threadIds ?? [callerId];

function formatBatchReport(
  targets: readonly string[],
  failures: ReadonlyMap<string, string>,
): string {
  return targets
    .map((threadId) => {
      const failure = failures.get(threadId);
      return failure === undefined ? `- ${threadId}: done` : `- ${threadId}: ${failure}`;
    })
    .join("\n");
}

export async function executeThreadOrganizeAction(
  deps: AgentToolDeps,
  input: ThreadOrganizeInput,
  callerThreadId: string,
): Promise<string> {
  switch (input.action) {
    case "thread_settle": {
      const targets = targetIds(input.thread_ids, callerThreadId);
      const outcome = await deps.actions.settleThreads(targets, input.settled);
      const failures = new Map(outcome.failed.map((f) => [f.threadId, f.message]));
      return formatBatchReport(targets, failures);
    }

    case "thread_snooze": {
      if (input.until === undefined) {
        return "until is required for thread_snooze (pass an ISO 8601 timestamp or null to unsnooze).";
      }
      const targets = targetIds(input.thread_ids, callerThreadId);
      let snoozedUntil: number | null = null;
      if (input.until !== null) {
        const parsed = Date.parse(input.until);
        if (Number.isNaN(parsed)) {
          return `Could not read ${quoteName(input.until)} as a time. Use an ISO 8601 time with an offset, or null.`;
        }
        if (parsed <= Date.now()) {
          return "That time is in the past. Give a future time, or pass null to unsnooze.";
        }
        snoozedUntil = parsed;
      }
      const outcome = await deps.actions.snoozeThreads(targets, snoozedUntil);
      const failures = new Map(outcome.failed.map((f) => [f.threadId, f.message]));
      return formatBatchReport(targets, failures);
    }

    case "thread_pin": {
      const targets = targetIds(input.thread_ids, callerThreadId);
      const outcome = await deps.actions.setThreadsPinned(targets, input.pinned);
      const failures = new Map(outcome.failed.map((f) => [f.threadId, f.message]));
      return formatBatchReport(targets, failures);
    }

    case "thread_rename": {
      if (input.renames !== undefined && input.renames.length > 0) {
        const items: { threadId: string; title: string }[] = [];
        for (const entry of input.renames) {
          const trimmed = entry.name.trim();
          if (trimmed.length === 0) {
            return `Blank title for thread ${entry.id}. Each entry in renames needs a non-empty name.`;
          }
          items.push({ threadId: entry.id, title: trimmed });
        }
        const outcome = await deps.actions.renameThreads(items);
        const failures = new Map(outcome.failed.map((f) => [f.threadId, f.message]));
        return formatBatchReport(
          items.map((item) => item.threadId),
          failures,
        );
      }
      const trimmed = input.title?.trim() ?? "";
      if (trimmed.length === 0) {
        return "title (or renames) is required for thread_rename.";
      }
      const target = input.thread_id ?? callerThreadId;
      const outcome = await deps.actions.renameThreads([{ threadId: target, title: trimmed }]);
      return outcome.failed.length === 0
        ? `Renamed ${target} to ${quoteName(trimmed)}.`
        : `bb would not rename ${target}: ${outcome.failed[0]?.message ?? "The thread may be gone, or the title refused."}`;
    }

    default: {
      const _exhaustive: never = input.action;
      return _exhaustive;
    }
  }
}
