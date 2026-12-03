import type {
  ChannelMemberSummaryDto,
  ChannelTopology,
  ChannelTopologyStepDto,
  ResolvedLocale,
} from "../schemas/concierge.ts";

export interface ChannelTopologyPresetSpec {
  readonly id: Exclude<ChannelTopology, "free">;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly descZh: string;
  readonly descEn: string;
}

export const CHANNEL_TOPOLOGY_SPECS: readonly ChannelTopologyPresetSpec[] = [
  {
    id: "sequential",
    labelZh: "串行接力",
    labelEn: "Sequential",
    descZh: "按顺序拆解研究 → 结构化交付",
    descEn: "Ordered handoff from research to synthesis",
  },
  {
    id: "review",
    labelZh: "方案评审",
    labelEn: "Peer Review",
    descZh: "首稿提出 → 成员挑刺评审 → 修订定稿",
    descEn: "Draft -> peer critique -> revised final output",
  },
  {
    id: "debate",
    labelZh: "正反辩论",
    labelEn: "Debate",
    descZh: "多视角正反交锋 → 主导幕僚综合裁决",
    descEn: "Pro vs counter arguments -> Lead verdict",
  },
];

function orderedMembers(
  members: readonly ChannelMemberSummaryDto[],
  leadAgentId: string | null,
): ChannelMemberSummaryDto[] {
  if (!leadAgentId) return [...members];
  const lead = members.find((m) => m.id === leadAgentId);
  const rest = members.filter((m) => m.id !== leadAgentId);
  return lead ? [lead, ...rest] : [...members];
}

export function buildTopologySteps(args: {
  readonly topology: Exclude<ChannelTopology, "free">;
  readonly members: readonly ChannelMemberSummaryDto[];
  readonly leadAgentId: string | null;
  readonly locale: ResolvedLocale;
}): ChannelTopologyStepDto[] {
  const pool = orderedMembers(args.members, args.leadAgentId);
  const first = pool[0];
  if (!first) return [];

  const second = pool[1] ?? first;
  const third = pool[2] ?? first;
  const isZh = args.locale === "zh";

  if (args.topology === "sequential") {
    if (pool.length === 1) {
      return [
        {
          agentId: first.id,
          agentName: first.name,
          roleLabel: isZh ? "研究与成文" : "Research & Deliver",
          status: "running",
          summary: null,
        },
      ];
    }
    const steps: ChannelTopologyStepDto[] = pool.map((m, idx) => ({
      agentId: m.id,
      agentName: m.name,
      roleLabel:
        idx === 0
          ? isZh
            ? "1. 梳理输入与初稿"
            : "1. Frame & Draft"
          : idx === pool.length - 1
            ? isZh
              ? `${idx + 1}. 汇总定稿`
              : `${idx + 1}. Synthesize Final`
            : isZh
              ? `${idx + 1}. 深化补充`
              : `${idx + 1}. Refine`,
      status: idx === 0 ? "running" : "pending",
      summary: null,
    }));
    return steps;
  }

  if (args.topology === "review") {
    const drafter = pool.length >= 2 ? second : first;
    const reviewer = first;
    return [
      {
        agentId: drafter.id,
        agentName: drafter.name,
        roleLabel: isZh ? "1. 提出初版方案" : "1. Initial Proposal",
        status: "running",
        summary: null,
      },
      {
        agentId: reviewer.id,
        agentName: reviewer.name,
        roleLabel: isZh ? "2. 交叉评审挑刺" : "2. Critical Review",
        status: "pending",
        summary: null,
      },
      {
        agentId: drafter.id,
        agentName: drafter.name,
        roleLabel: isZh ? "3. 吸收意见定稿" : "3. Final Revision",
        status: "pending",
        summary: null,
      },
    ];
  }

  // Debate: Member A proposes upside -> Member B stress-tests risks -> Lead renders verdict
  const advocate = pool.length >= 2 ? second : first;
  const challenger = pool.length >= 3 ? third : pool.length >= 2 ? first : first;
  const judge = first;
  return [
    {
      agentId: advocate.id,
      agentName: advocate.name,
      roleLabel: isZh ? "1. 正方论证价值与收益" : "1. Advocate Case",
      status: "running",
      summary: null,
    },
    {
      agentId: challenger.id,
      agentName: challenger.name,
      roleLabel: isZh ? "2. 反方质疑边界与风险" : "2. Counter & Risks",
      status: "pending",
      summary: null,
    },
    {
      agentId: judge.id,
      agentName: judge.name,
      roleLabel: isZh ? "3. 主导幕僚裁决总结" : "3. Lead Synthesis",
      status: "pending",
      summary: null,
    },
  ];
}

export function buildTopologyStepPrompt(args: {
  readonly topology: Exclude<ChannelTopology, "free">;
  readonly topic: string;
  readonly stepIndex: number;
  readonly steps: readonly ChannelTopologyStepDto[];
  readonly channelName: string;
}): string {
  const step = args.steps[args.stepIndex];
  const prior = args.steps
    .slice(0, args.stepIndex)
    .map(
      (s, i) =>
        `Step ${i + 1} (${s.agentName} · ${s.roleLabel}):\n${s.summary ?? "(completed)"}`,
    )
    .join("\n\n");

  return [
    `# Concierge #Channel Topology Turn (#${args.channelName})`,
    `Workflow Mode: ${args.topology.toUpperCase()}`,
    `Current Step (${args.stepIndex + 1}/${args.steps.length}): ${step?.roleLabel ?? "Execute"}`,
    `Topic / Request: ${args.topic}`,
    prior ? `\n## Prior Team Contributions\n${prior}` : "",
    "",
    "Respond concisely, build directly on prior contributions where present, and avoid repeating the entire prompt.",
  ]
    .filter(Boolean)
    .join("\n");
}
