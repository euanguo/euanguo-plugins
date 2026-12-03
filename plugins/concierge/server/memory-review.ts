import { resolveLocale } from "../lib/domain/i18n.ts";
import {
  extractCandidateLessonsFromTranscript,
  shouldTriggerMemoryReview,
} from "../lib/domain/memory-review.ts";
import type { LessonProposalDto } from "../lib/schemas/concierge.ts";
import type { ConciergeService } from "./service.ts";
import type { ConciergeStore } from "./store.ts";

export function createMemoryReviewService(args: {
  readonly store: ConciergeStore;
  readonly service: ConciergeService;
}) {
  const { store, service } = args;

  function reviewAgentMemories(
    agentId: string,
    options?: { readonly force?: boolean; readonly nowMs?: number },
  ): { createdCount: number; proposals: LessonProposalDto[] } {
    const agent = store.getAgentSummary(agentId);
    if (!agent || agent.archived) {
      return { createdCount: 0, proposals: [] };
    }
    const now = options?.nowMs ?? Date.now();
    const cursor = store.getMemoryReviewCursor(agentId);
    if (cursor.latestSeq <= cursor.lastReviewedSeq) {
      return { createdCount: 0, proposals: [] };
    }
    if (
      !options?.force &&
      !shouldTriggerMemoryReview({
        latestSeq: cursor.latestSeq,
        lastReviewedSeq: cursor.lastReviewedSeq,
        lastActivityAt: cursor.lastActivityAt,
        now,
      })
    ) {
      return { createdCount: 0, proposals: [] };
    }

    const entries = store.listUnreviewedChatEntries(
      agentId,
      cursor.lastReviewedSeq,
      40,
    );
    const existingMemories = store.listMemoryBlocks(agentId);
    const existingPendingTitles = store
      .listLessonProposals({ agentId, status: "pending" })
      .map((p) => p.title);
    const locale = resolveLocale(store.getGlobalSettings().locale);

    const candidates = extractCandidateLessonsFromTranscript({
      entries,
      existingMemories,
      existingPendingTitles,
      locale,
      limit: 2,
    });

    const created: LessonProposalDto[] = [];
    for (const c of candidates) {
      try {
        const proposal = store.createLessonProposal({
          agentId,
          sourceKind: "memory_review",
          sourceRefId: `seq_${cursor.latestSeq}`,
          targetKind: c.targetKind,
          title: c.title,
          rationale: c.rationale,
          proposedContent: c.proposedContent,
        });
        created.push(proposal);
      } catch {
        // Ignore if duplicate or rejected by sensitive filter
      }
    }

    store.updateMemoryReviewCursor(agentId, cursor.latestSeq);
    if (created.length > 0) {
      service.publishToday();
      service.publishChat();
    }
    return { createdCount: created.length, proposals: created };
  }

  function sweepDueAgents(nowMs = Date.now()): number {
    let totalCreated = 0;
    for (const agent of store.listAgents(false)) {
      if (agent.paused) continue;
      const res = reviewAgentMemories(agent.id, { force: false, nowMs });
      totalCreated += res.createdCount;
    }
    return totalCreated;
  }

  return {
    reviewAgentMemories,
    sweepDueAgents,
  };
}

export type ConciergeMemoryReviewService = ReturnType<
  typeof createMemoryReviewService
>;
