import type {
  ChannelStepPhase,
  ChannelTopology,
  StewardLocale,
} from "../../lib/domain/types.ts";
import { textMentionsCandidate } from "../../lib/domain/mentions.ts";
import { resolveEffectiveLocale } from "../../lib/domain/settings.ts";

export interface TopologyMember {
  readonly stewardId: string;
  readonly stewardName: string;
  readonly stewardSlug: string;
  readonly roleLabel?: string;
  readonly position?: number;
}

export interface PlannedChannelStep {
  readonly stewardId: string;
  readonly stewardName: string;
  readonly stewardSlug: string;
  readonly roleLabel: string;
  readonly phase: ChannelStepPhase;
  readonly instruction: string;
}

export interface PlanTopologyArgs {
  readonly topology: ChannelTopology;
  readonly members: readonly TopologyMember[];
  readonly leadStewardId?: string | null;
  readonly maxTurns?: number;
  readonly prompt?: string;
  readonly mentionsText?: string;
  readonly locale?: StewardLocale;
  readonly includeRevision?: boolean;
}

export const CHANNEL_MAX_TURNS_LIMIT = 12;
export const CHANNEL_DEFAULT_MAX_TURNS = 6;

export function clampChannelMaxTurns(value: number | undefined): number {
  const numeric = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : CHANNEL_DEFAULT_MAX_TURNS;
  return Math.min(CHANNEL_MAX_TURNS_LIMIT, Math.max(1, numeric));
}

function sortMembers(members: readonly TopologyMember[]): TopologyMember[] {
  return [...members].sort((a, b) => {
    const posA = a.position ?? 0;
    const posB = b.position ?? 0;
    if (posA !== posB) return posA - posB;
    return a.stewardName.localeCompare(b.stewardName);
  });
}

export function resolveFreeTargets(args: {
  readonly members: readonly TopologyMember[];
  readonly leadStewardId?: string | null;
  readonly text: string;
  readonly maxTargets?: number;
}): TopologyMember[] {
  const ordered = sortMembers(args.members);
  if (ordered.length === 0) return [];
  const limit = Math.max(1, args.maxTargets ?? CHANNEL_DEFAULT_MAX_TURNS);
  const mentioned = ordered.filter((member) =>
    textMentionsCandidate(args.text, {
      slug: member.stewardSlug,
      name: member.stewardName,
    }),
  );
  if (mentioned.length > 0) return mentioned.slice(0, limit);
  const lead = args.leadStewardId
    ? ordered.find((member) => member.stewardId === args.leadStewardId)
    : undefined;
  return [lead ?? ordered[0]].filter((entry): entry is TopologyMember => Boolean(entry));
}

export function planChannelTopology(args: PlanTopologyArgs): PlannedChannelStep[] {
  const maxTurns = clampChannelMaxTurns(args.maxTurns);
  const locale = resolveEffectiveLocale(args.locale ?? "auto", args.prompt);
  const isZh = locale === "zh";
  const ordered = sortMembers(args.members);
  if (ordered.length === 0) return [];
  const lead =
    (args.leadStewardId
      ? ordered.find((member) => member.stewardId === args.leadStewardId)
      : undefined) ?? ordered[0];

  const toStep = (
    member: TopologyMember,
    roleLabel: string,
    phase: ChannelStepPhase,
    instruction: string,
  ): PlannedChannelStep => ({
    stewardId: member.stewardId,
    stewardName: member.stewardName,
    stewardSlug: member.stewardSlug,
    roleLabel,
    phase,
    instruction,
  });

  if (args.topology === "free") {
    const targets = resolveFreeTargets({
      members: ordered,
      leadStewardId: args.leadStewardId,
      text: args.mentionsText ?? args.prompt ?? "",
      maxTargets: maxTurns,
    });
    return targets.slice(0, maxTurns).map((member, idx) =>
      toStep(
        member,
        isZh ? `自由发言 ${idx + 1}` : `Free turn ${idx + 1}`,
        "free",
        isZh
          ? `以 ${member.stewardName} 的视角简洁回应频道请求，必要时点名其他成员补充。`
          : `Respond concisely as ${member.stewardName}; mention other members when their input is needed.`,
      ),
    );
  }

  if (args.topology === "sequential") {
    const slice = ordered.slice(0, maxTurns);
    return slice.map((member, idx) => {
      const isFirst = idx === 0;
      const isLast = idx === slice.length - 1;
      const roleLabel = isZh
        ? `${idx + 1}. ${isFirst ? "梳理输入与初稿" : isLast ? "汇总定稿" : "深化补充"}`
        : `${idx + 1}. ${isFirst ? "Frame & Draft" : isLast ? "Synthesize Final" : "Refine"}`;
      const instruction = isZh
        ? isFirst
          ? "先梳理请求与关键约束，给出清晰初稿，供后续成员接力完善。"
          : isLast
            ? "综合前面所有成员产出，输出结构化最终结论并指出剩余风险。"
            : "基于前序产出深化细节、补齐证据与遗漏，避免重复已确认内容。"
        : isFirst
          ? "Frame the request and constraints, then produce a clear first draft for the next member."
          : isLast
            ? "Synthesize all prior contributions into a crisp final answer and call out remaining risks."
            : "Build on prior contributions, fill evidence gaps, and avoid repeating settled points.";
      return toStep(member, roleLabel, "sequential", instruction);
    });
  }

  if (args.topology === "review") {
    const producer = lead;
    const reviewer =
      ordered.find((member) => member.stewardId !== producer.stewardId) ?? producer;
    const steps: PlannedChannelStep[] = [
      toStep(
        producer,
        isZh ? "1. 提出初版方案" : "1. Initial Proposal",
        "draft",
        isZh
          ? "提出清晰可执行的初版方案，列出关键假设、边界与验证方式。"
          : "Produce a concrete initial proposal with assumptions, boundaries, and verification steps.",
      ),
    ];
    if (maxTurns >= 2) {
      steps.push(
        toStep(
          reviewer,
          isZh ? "2. 交叉评审挑刺" : "2. Critical Review",
          "review",
          isZh
            ? "严格评审初版方案：指出缺陷、回归风险与缺失验证；如无阻塞请明确回复 LGTM / approved，否则以 Needs revision 开头列出必须修改项。"
            : "Review the proposal for defects, regressions, and missing verification. If clear, reply with LGTM / approved; otherwise start with Needs revision and list required fixes.",
        ),
      );
    }
    if (args.includeRevision && maxTurns >= 3 && steps.length < maxTurns) {
      steps.push(
        toStep(
          producer,
          isZh ? "3. 吸收意见定稿" : "3. Final Revision",
          "revision",
          isZh
            ? "吸收评审意见修订方案，逐条说明已修复项与仍需确认的风险。"
            : "Revise the proposal to address every review point and summarize remaining risks.",
        ),
      );
    }
    return steps.slice(0, maxTurns);
  }

  // debate: synthesis verdict by leadStewardId (or final member when no lead is set)
  const judge =
    (args.leadStewardId
      ? ordered.find((member) => member.stewardId === args.leadStewardId)
      : undefined) ?? ordered[ordered.length - 1];
  const participantBudget = Math.max(1, maxTurns - 1);
  const participantCount = Math.min(ordered.length, participantBudget);
  const participants = ordered.slice(0, participantCount);
  const steps: PlannedChannelStep[] = participants.map((member, idx) => {
    const stance =
      idx === 0
        ? isZh
          ? "正方立场：论证该方案的收益、可行性与最佳路径。"
          : "Advocate stance: argue the upside, feasibility, and strongest path forward."
        : idx === 1
          ? isZh
            ? "反方立场：质疑边界条件、风险、成本与失败模式。"
            : "Challenger stance: stress-test risks, edge cases, costs, and failure modes."
          : isZh
            ? `独立视角 ${idx + 1}：补充前两方遗漏的关键权衡。`
            : `Independent stance ${idx + 1}: add overlooked tradeoffs beyond the first two views.`;
    return toStep(
      member,
      isZh
        ? `${idx + 1}. ${idx === 0 ? "正方论证" : idx === 1 ? "反方质疑" : "独立视角"}`
        : `${idx + 1}. ${idx === 0 ? "Advocate Case" : idx === 1 ? "Counter & Risks" : "Independent View"}`,
      "stance",
      stance,
    );
  });
  if (steps.length < maxTurns) {
    steps.push(
      toStep(
        judge,
        isZh ? "3. 主导裁决总结" : "Lead Synthesis",
        "synthesis",
        isZh
          ? "综合各方立场给出明确裁决、理由与下一步行动。"
          : "Synthesize the stances into a clear verdict, rationale, and next actions.",
      ),
    );
  }
  return steps.slice(0, maxTurns);
}

export function createRevisionStep(args: {
  readonly producer: TopologyMember;
  readonly locale?: StewardLocale;
  readonly textHint?: string;
}): PlannedChannelStep {
  const resolved =
    args.locale === "zh" || args.locale === "en"
      ? args.locale
      : resolveEffectiveLocale("auto", args.textHint ?? "en");
  const isZh = resolved === "zh";
  return {
    stewardId: args.producer.stewardId,
    stewardName: args.producer.stewardName,
    stewardSlug: args.producer.stewardSlug,
    roleLabel: isZh ? "3. 吸收意见定稿" : "3. Final Revision",
    phase: "revision",
    instruction: isZh
      ? "吸收评审意见修订方案，逐条说明已修复项与仍需确认的风险。"
      : "Revise the proposal to address every review point and summarize remaining risks.",
  };
}

export function reviewNeedsRevision(text: string): boolean {
  const cleaned = text.trim();
  if (!cleaned) return false;

  // Explicit negated approval always demands revision.
  if (
    /\b(?:not|isn'?t|is\s+not|never|wasn'?t|was\s+not)\s+(?:approved|lgtm|ready|ok)\b|未通过|不通过|没有通过|尚未通过|未获通过/i.test(
      cleaned,
    )
  ) {
    return true;
  }

  // Mask negated issue phrases so "no blocker" / "无问题" never triggers revision.
  const masked = cleaned
    .replace(
      /\b(?:no|without|zero)\s+(?:blockers?|issues?|changes?\s+needed|problems?)\b/gi,
      " ",
    )
    .replace(/没有?(?:发现)?(?:任何)?(?:问题|阻塞|阻碍|风险)|无(?:问题|阻塞|阻碍|风险)/g, " ");

  const issuePattern =
    /\b(?:needs?\s+revision|changes?\s+requested|must\s+revise|please\s+revise|revise\s+before|not\s+ready|reject(?:ed)?|blockers?|must\s+fix|fix\s+before|critical|missing\s+tests?|rollback\s+path)\b|需修改|需要修改|请修改|打回|不通过|未通过|建议修改|有待改进|存在问题|有问题|问题|风险/i;
  return issuePattern.test(masked);
}

export function buildTopologyStepPrompt(args: {
  readonly topology: ChannelTopology;
  readonly step: PlannedChannelStep;
  readonly stepIndex: number;
  readonly totalSteps: number;
  readonly priorSummaries: readonly { readonly roleLabel: string; readonly stewardName: string; readonly summary: string }[];
  readonly channelName: string;
  readonly locale?: StewardLocale;
}): string {
  const isZh = resolveEffectiveLocale(args.locale ?? "auto") === "zh";
  const prior = args.priorSummaries
    .map(
      (entry, idx) =>
        `Step ${idx + 1} (${entry.stewardName} · ${entry.roleLabel}):\n${entry.summary}`,
    )
    .join("\n\n");
  const lines = [
    isZh
      ? `# Steward #协同频道 拓扑回合 (#${args.channelName})`
      : `# Steward #Channel Topology Turn (#${args.channelName})`,
    isZh
      ? `协作模式: ${args.topology.toUpperCase()}`
      : `Workflow Mode: ${args.topology.toUpperCase()}`,
    isZh
      ? `当前步骤 (${args.stepIndex + 1}/${args.totalSteps}): ${args.step.roleLabel}`
      : `Current Step (${args.stepIndex + 1}/${args.totalSteps}): ${args.step.roleLabel}`,
    isZh ? `角色指令: ${args.step.instruction}` : `Role Instruction: ${args.step.instruction}`,
    prior
      ? isZh
        ? `\n## 前序成员产出\n${prior}`
        : `\n## Prior Team Contributions\n${prior}`
      : "",
    "",
    isZh
      ? "请简洁作答，承接前序产出，不要重复整段提示词。"
      : "Respond concisely, build directly on prior contributions where present, and avoid repeating the entire prompt.",
  ];
  return lines.filter(Boolean).join("\n");
}
