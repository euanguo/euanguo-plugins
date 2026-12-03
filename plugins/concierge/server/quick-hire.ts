import { resolveLocale } from "../lib/domain/i18n.ts";
import { TEAM_PACK_DEFS } from "../lib/domain/quick-hire.ts";
import type {
  AgentSummaryDto,
  ChannelSummaryDto,
} from "../lib/schemas/concierge.ts";
import type { ConciergeChannelService } from "./channel-service.ts";
import type { ConciergeRoutineService } from "./routines.ts";
import type { ConciergeService } from "./service.ts";
import type { ConciergeStore } from "./store.ts";

export function hireTeamPackInStore(args: {
  readonly store: ConciergeStore;
  readonly service?: ConciergeService;
  readonly routineService?: ConciergeRoutineService;
  readonly channelService?: ConciergeChannelService;
  readonly packId: string;
  readonly createChannel?: boolean;
  readonly sectionId?: string | null;
}): {
  readonly agents: AgentSummaryDto[];
  readonly channel: ChannelSummaryDto | null;
} {
  const { store, service, routineService, channelService, packId } = args;
  const pack = TEAM_PACK_DEFS.find((p) => p.id === packId);
  if (!pack) {
    throw new Error(`Unknown team pack: ${packId}`);
  }
  const locale = resolveLocale(store.getGlobalSettings().locale);
  const existingSections = store.listSections();
  const targetSectionId =
    args.sectionId !== undefined
      ? args.sectionId
      : (existingSections[0]?.id ?? null);

  const createdAgents: AgentSummaryDto[] = [];
  for (const member of pack.members) {
    const created = store.createAgent({
      name: member.name[locale],
      roleTitle: member.roleTitle[locale],
      avatarColor:
        member.avatarConfig.kind === "bot" ? member.avatarConfig.color : "#3b82f6",
      avatarEmoji: "🧭",
      avatarConfig: member.avatarConfig,
      sectionId: targetSectionId,
      autonomyLevel: member.autonomyLevel,
      preferredChatMode: "native",
      instructions: member.instructions[locale],
    });
    createdAgents.push(created);

    if (member.defaultRoutine) {
      if (routineService) {
        routineService.saveRoutineWithSchedule({
          agentId: created.id,
          title: member.defaultRoutine.title[locale],
          cron: member.defaultRoutine.cron,
          prompt: member.defaultRoutine.prompt[locale],
          enabled: true,
        });
      } else {
        store.saveRoutine({
          agentId: created.id,
          title: member.defaultRoutine.title[locale],
          cron: member.defaultRoutine.cron,
          prompt: member.defaultRoutine.prompt[locale],
          enabled: true,
        });
      }
    }
  }

  let channel: ChannelSummaryDto | null = null;
  if (args.createChannel !== false && createdAgents.length > 0) {
    const channelInput = {
      name: pack.channelName[locale],
      topic: pack.channelTopic[locale],
      leadAgentId: createdAgents[0]?.id ?? null,
      memberAgentIds: createdAgents.map((a) => a.id),
    };
    channel = channelService
      ? channelService.createChannel(channelInput)
      : store.createChannel(channelInput);
  }

  service?.publishAll();
  return { agents: createdAgents, channel };
}
