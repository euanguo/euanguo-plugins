import { resolveLocale } from "../lib/domain/i18n.ts";
import type {
  ApprovalRequestDto,
  LessonProposalDto,
} from "../lib/schemas/concierge.ts";
import type { ConciergeService } from "./service.ts";
import type { ConciergeStore } from "./store.ts";

export function createLessonService(args: {
  readonly store: ConciergeStore;
  readonly service: ConciergeService;
}) {
  const { store, service } = args;

  function draftLessonFromApproval(input: {
    approval: ApprovalRequestDto;
    choice: "approved" | "denied";
    note?: string | null;
  }): LessonProposalDto | null {
    const trimmedNote = input.note?.trim() ?? "";
    if (input.choice === "approved" && trimmedNote.length < 6) {
      return null;
    }
    const locale = resolveLocale(store.getGlobalSettings().locale);

    const title =
      locale === "zh"
        ? input.choice === "denied"
          ? `禁止未经批准执行：${input.approval.title.slice(0, 36)}`
          : `审批补充准则：${input.approval.title.slice(0, 36)}`
        : input.choice === "denied"
          ? `Restrict action: ${input.approval.title.slice(0, 44)}`
          : `Approval guidance: ${input.approval.title.slice(0, 44)}`;

    const rationale =
      locale === "zh"
        ? `来源：审批「${input.approval.title}」被${input.choice === "denied" ? "拒绝" : "附注通过"}${trimmedNote ? `（${trimmedNote}）` : ""}`
        : `Derived from approval "${input.approval.title}" (${input.choice})${trimmedNote ? `: ${trimmedNote}` : ""}`;

    const proposedContent =
      locale === "zh"
        ? `当涉及「${input.approval.title}」或类似操作（${input.approval.actionSummary.slice(0, 90)}）时：${
            input.choice === "denied"
              ? "默认禁止直接执行，须先说明影响并征求用户明确批准"
              : "执行前优先遵守用户备注"
          }${trimmedNote ? ` —— ${trimmedNote}` : ""}。`
        : `When handling "${input.approval.title}" (${input.approval.actionSummary.slice(0, 90)}): ${
            input.choice === "denied"
              ? "never execute autonomously; explain impact and request explicit confirmation first"
              : "follow owner guidance"
          }${trimmedNote ? ` — ${trimmedNote}` : ""}.`;

    try {
      const created = store.createLessonProposal({
        agentId: input.approval.agentId,
        sourceKind:
          input.choice === "denied" ? "approval_denial" : "approval_note",
        sourceRefId: input.approval.id,
        targetKind: "soul_append",
        title,
        rationale,
        proposedContent,
      });
      service.publishAll();
      return created;
    } catch {
      // Do not fail approval resolution if content triggers sensitive filter
      return null;
    }
  }

  function createLessonProposal(input: {
    agentId: string;
    sourceKind?: LessonProposalDto["sourceKind"];
    sourceRefId?: string | null;
    targetKind: LessonProposalDto["targetKind"];
    title: string;
    rationale: string;
    proposedContent: string;
  }): LessonProposalDto {
    const proposal = store.createLessonProposal({
      agentId: input.agentId,
      sourceKind: input.sourceKind ?? "manual_feedback",
      sourceRefId: input.sourceRefId ?? null,
      targetKind: input.targetKind,
      title: input.title,
      rationale: input.rationale,
      proposedContent: input.proposedContent,
    });
    service.publishAll();
    return proposal;
  }

  function acceptLessonProposal(proposalId: string): LessonProposalDto {
    const proposal = store.getLessonProposal(proposalId);
    if (!proposal) {
      throw new Error(`Lesson proposal not found: ${proposalId}`);
    }
    if (proposal.status !== "pending") {
      return proposal;
    }

    if (proposal.targetKind === "soul_append") {
      const detail = store.getAgentDetail(proposal.agentId);
      const currentBody = detail.activeSoul?.instructions?.trim() ?? "";
      const bullet = `- ${proposal.proposedContent.trim()}`;
      const nextInstructions = currentBody
        ? currentBody.includes(proposal.proposedContent.trim())
          ? currentBody
          : `${currentBody}\n${bullet}`
        : bullet;
      store.saveSoulRevision({
        agentId: proposal.agentId,
        title: detail.activeSoul?.title || "Soul",
        instructions: nextInstructions,
        sourceKind: "lesson",
        diffNote: `Lesson: ${proposal.title}`,
      });
    } else {
      store.upsertMemoryBlock({
        agentId: proposal.agentId,
        title: proposal.title.slice(0, 80),
        body: proposal.proposedContent.slice(0, 500),
        pinned: true,
        active: true,
        source: "lesson",
      });
    }

    const updated = store.updateLessonProposalStatus(proposalId, "accepted");
    service.publishAll();
    return updated;
  }

  function dismissLessonProposal(proposalId: string): LessonProposalDto {
    const updated = store.updateLessonProposalStatus(proposalId, "dismissed");
    service.publishAll();
    return updated;
  }

  return {
    draftLessonFromApproval,
    createLessonProposal,
    acceptLessonProposal,
    dismissLessonProposal,
  };
}

export type ConciergeLessonService = ReturnType<typeof createLessonService>;
