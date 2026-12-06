import { useEffect, useMemo, useRef, useState } from "react";
import { useSdk, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";

import { threadIsWorking } from "@/lib/domain/inbox";

export interface ThreadSemanticSummary {
  readonly kind: "question" | "approval" | "step" | "reply" | "activity";
  readonly text: string;
}

const MAX_SUMMARIZED_THREADS = 24;
const MAX_CONCURRENCY = 4;
const MAX_SUMMARY_CHARS = 120;

const summaryCache = new Map<string, ThreadSemanticSummary | null>();

function stripMarkdownInline(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/(^|\s)#{1,6}\s+/gu, "$1")
    .replace(/(\*\*|__)(.*?)\1/gu, "$2")
    .replace(/(^|\s)[-*•]\s+/gu, "$1")
    .replace(/(^|\s)>\s+/gu, "$1")
    .replace(/[*`]+/gu, "");
}

function normalizeSnippet(raw: string): string {
  const collapsed = stripMarkdownInline(raw).replace(/\s+/gu, " ").trim();
  if (collapsed.length <= MAX_SUMMARY_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_SUMMARY_CHARS - 1).trimEnd()}…`;
}

function cacheKeyFor(thread: PluginSidebarThread): string {
  return `${thread.id}\0${thread.updatedAt}\0${thread.status}\0${thread.hasPendingInteraction ? 1 : 0}\0${thread.indicator}`;
}

function describeActivity(thread: PluginSidebarThread): ThreadSemanticSummary | null {
  const parts: string[] = [];
  if (thread.activity.backgroundAgents > 0) {
    const n = thread.activity.backgroundAgents;
    parts.push(`${n} background ${n === 1 ? "agent" : "agents"}`);
  }
  if (thread.activity.workflows > 0) {
    const n = thread.activity.workflows;
    parts.push(`${n} ${n === 1 ? "workflow" : "workflows"}`);
  }
  if (thread.activity.backgroundCommands > 0) {
    const n = thread.activity.backgroundCommands;
    parts.push(`${n} ${n === 1 ? "command" : "commands"}`);
  }
  if (thread.activity.planMode > 0) {
    parts.push("plan mode");
  }
  if (parts.length === 0) return null;
  return { kind: "activity", text: `Running ${parts.join(", ")}` };
}

function extractInteractionSummary(interactions: unknown): ThreadSemanticSummary | null {
  if (!Array.isArray(interactions) || interactions.length === 0) return null;
  for (const item of interactions) {
    if (typeof item !== "object" || item === null) continue;
    const payload = (item as { payload?: unknown }).payload;
    if (typeof payload !== "object" || payload === null) continue;
    const rec = payload as Record<string, unknown>;
    if (rec.kind === "user_question" && Array.isArray(rec.questions)) {
      const first = rec.questions[0];
      if (typeof first === "object" && first !== null) {
        const prompt = (first as { prompt?: unknown }).prompt;
        if (typeof prompt === "string" && prompt.trim().length > 0) {
          return { kind: "question", text: normalizeSnippet(prompt) };
        }
      }
    }
    if (rec.kind === "approval") {
      if (typeof rec.reason === "string" && rec.reason.trim().length > 0) {
        return { kind: "approval", text: `Approval: ${normalizeSnippet(rec.reason)}` };
      }
      const subject = rec.subject;
      if (typeof subject === "object" && subject !== null) {
        const actions = (subject as { actions?: unknown }).actions;
        if (Array.isArray(actions) && actions.length > 0) {
          const firstAction = actions[0] as { command?: unknown; name?: unknown } | undefined;
          const label =
            typeof firstAction?.command === "string"
              ? firstAction.command
              : typeof firstAction?.name === "string"
                ? firstAction.name
                : null;
          if (label && label.trim().length > 0) {
            return { kind: "approval", text: `Approve: ${normalizeSnippet(label)}` };
          }
        }
      }
      return { kind: "approval", text: "Waiting for approval" };
    }
  }
  return null;
}

function extractHeadStateSummary(head: unknown): ThreadSemanticSummary | null {
  if (typeof head !== "object" || head === null) return null;
  const rec = head as {
    pendingTodos?: { items?: readonly { status?: unknown; text?: unknown }[] } | null;
    activePromptMode?: { mode?: unknown } | null;
  };
  const items = rec.pendingTodos?.items;
  if (Array.isArray(items) && items.length > 0) {
    const active = items.find(
      (item) => item.status === "in_progress" && typeof item.text === "string" && item.text.trim().length > 0,
    );
    if (active && typeof active.text === "string") {
      return { kind: "step", text: normalizeSnippet(active.text) };
    }
    const nextPending = items.find(
      (item) => item.status === "pending" && typeof item.text === "string" && item.text.trim().length > 0,
    );
    if (nextPending && typeof nextPending.text === "string") {
      return { kind: "step", text: normalizeSnippet(nextPending.text) };
    }
  }
  if (rec.activePromptMode?.mode === "plan") {
    return { kind: "step", text: "Drafting implementation plan…" };
  }
  return null;
}

function extractOutlineSummary(outline: unknown): ThreadSemanticSummary | null {
  if (typeof outline !== "object" || outline === null) return null;
  const items = (outline as { items?: readonly { role?: unknown; preview?: unknown }[] }).items;
  if (!Array.isArray(items) || items.length === 0) return null;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (
      item !== undefined &&
      item.role === "assistant" &&
      typeof item.preview === "string" &&
      item.preview.trim().length > 0
    ) {
      return { kind: "reply", text: normalizeSnippet(item.preview) };
    }
  }
  return null;
}

/**
 * Lazily fetches one-line semantic subtitles (blocking question/approval,
 * active plan step, or latest assistant takeaway) for visible Space board rows.
 *
 * Bounded to `MAX_SUMMARIZED_THREADS`, memoized by thread freshness key, and
 * skipped completely while the Threads tab is hidden.
 */
export function useThreadSummaries(
  threads: readonly PluginSidebarThread[],
  enabled: boolean,
): ReadonlyMap<string, ThreadSemanticSummary> {
  const sdk = useSdk();
  const [tick, setTick] = useState(0);
  const inFlightRef = useRef<Set<string>>(new Set());

  const targets = useMemo(
    () => threads.slice(0, MAX_SUMMARIZED_THREADS),
    [threads],
  );
  const signature = useMemo(
    () => targets.map(cacheKeyFor).join("|"),
    [targets],
  );

  useEffect(() => {
    if (!enabled || targets.length === 0) return;
    let cancelled = false;
    const pending = targets.filter((thread) => {
      const key = cacheKeyFor(thread);
      return !summaryCache.has(key) && !inFlightRef.current.has(key);
    });
    if (pending.length === 0) return;

    const loadOne = async (thread: PluginSidebarThread): Promise<void> => {
      const key = cacheKeyFor(thread);
      inFlightRef.current.add(key);
      try {
        let resolved: ThreadSemanticSummary | null = null;
        if (thread.hasPendingInteraction || thread.indicator === "waiting-for-input") {
          const list = await sdk.threads.interactions
            .list({ threadId: thread.id })
            .catch(() => null);
          resolved = extractInteractionSummary(list);
        }
        if (resolved === null && threadIsWorking(thread)) {
          const head = await sdk.threads
            .experimental_headState({ threadId: thread.id })
            .catch(() => null);
          resolved = extractHeadStateSummary(head) ?? describeActivity(thread);
        }
        if (resolved === null) {
          const outline = await sdk.threads
            .conversationOutline({ threadId: thread.id })
            .catch(() => null);
          resolved = extractOutlineSummary(outline) ?? describeActivity(thread);
        }
        summaryCache.set(key, resolved);
        if (summaryCache.size > 400) {
          const oldest = summaryCache.keys().next().value;
          if (typeof oldest === "string") summaryCache.delete(oldest);
        }
        if (!cancelled) setTick((n) => n + 1);
      } finally {
        inFlightRef.current.delete(key);
      }
    };

    let cursor = 0;
    const workers = Array.from(
      { length: Math.min(MAX_CONCURRENCY, pending.length) },
      async () => {
        while (!cancelled && cursor < pending.length) {
          const next = pending[cursor];
          cursor += 1;
          if (next !== undefined) await loadOne(next);
        }
      },
    );
    void Promise.all(workers);

    return () => {
      cancelled = true;
    };
  }, [enabled, sdk, signature, targets]);

  return useMemo(() => {
    void tick;
    const map = new Map<string, ThreadSemanticSummary>();
    for (const thread of targets) {
      const cached = summaryCache.get(cacheKeyFor(thread));
      if (cached !== undefined && cached !== null) {
        map.set(thread.id, cached);
      } else {
        const fallback = describeActivity(thread);
        if (fallback !== null) map.set(thread.id, fallback);
      }
    }
    return map;
  }, [targets, tick]);
}
