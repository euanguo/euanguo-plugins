import type {
  AgentSummaryDto,
  ChatEntryDto,
  MemoryBlockDto,
  SoulRevisionDto,
  WorkerTaskDto,
} from "../schemas/concierge.ts";

export const MEMORY_BUDGET_CHARS = 3_000;
export const SOUL_AND_MEMORY_BUDGET_CHARS = 8_192;
export const SEED_MAX_CHARS = 32_000;
export const DEFAULT_RESET_AT_TOKENS = 128_000;

export function shouldRollContext(input: {
  readonly estimatedTokens: number;
  readonly resetAtTokens?: number;
}): boolean {
  return input.estimatedTokens >= (input.resetAtTokens ?? DEFAULT_RESET_AT_TOKENS);
}

function truncateText(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1))}…`;
}

export function buildFrontDeskSeed(input: {
  readonly agent: Pick<
    AgentSummaryDto,
    "name" | "roleTitle" | "autonomyLevel" | "slug"
  >;
  readonly activeSoul: Pick<SoulRevisionDto, "instructions" | "version"> | null;
  readonly memoryBlocks: readonly MemoryBlockDto[];
  readonly openTasks: readonly WorkerTaskDto[];
  readonly recentEntries: readonly ChatEntryDto[];
  readonly ownerName?: string;
  readonly maxChars?: number;
}): string {
  const maxChars = input.maxChars ?? SEED_MAX_CHARS;
  const userLabel = input.ownerName?.trim() || "the user";

  const header = [
    `# Concierge Front Desk: ${input.agent.name} (@${input.agent.slug})`,
    `Role: ${input.agent.roleTitle} | Autonomy: ${input.agent.autonomyLevel} | Addressing: ${userLabel}`,
    `Rules: Keep front-desk replies short (1-3 lines unless asked for detail), stay in the user's language, and never claim work is done unless verified.`,
  ].join("\n");

  const activeMemories = input.memoryBlocks
    .filter((m) => m.active)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
    .slice(0, 32);

  let memoryUsed = 0;
  const memoryLines: string[] = [];
  for (const mem of activeMemories) {
    const line = `- [${mem.pinned ? "pinned" : "active"}] ${mem.title}: ${mem.body}`;
    if (memoryUsed + line.length + 1 > MEMORY_BUDGET_CHARS) break;
    memoryLines.push(line);
    memoryUsed += line.length + 1;
  }

  const remainingForSoul = Math.max(
    400,
    SOUL_AND_MEMORY_BUDGET_CHARS - memoryUsed,
  );
  const rawSoul = input.activeSoul?.instructions?.trim() || "";
  const soulSection = rawSoul
    ? `## Persona (Soul v${input.activeSoul?.version ?? 1})\n${truncateText(rawSoul, remainingForSoul)}`
    : "";

  const memorySection =
    memoryLines.length > 0
      ? `## Curated Memory\n${memoryLines.join("\n")}`
      : "";

  const taskLines = input.openTasks
    .filter((t) => t.status !== "done" && t.status !== "stopped")
    .slice(0, 12)
    .map((t) => `- [${t.status}] ${t.title}${t.summary ? ` — ${truncateText(t.summary, 120)}` : ""}`);
  const taskSection =
    taskLines.length > 0 ? `## Active Work\n${taskLines.join("\n")}` : "";

  const tailLines = input.recentEntries
    .slice(-12)
    .map((e) => `[${e.senderLabel}] ${truncateText(e.body.replace(/\s+/g, " "), 240)}`);
  const tailSection =
    tailLines.length > 0 ? `## Recent Conversation\n${tailLines.join("\n")}` : "";

  const assembled = [header, soulSection, memorySection, taskSection, tailSection]
    .filter(Boolean)
    .join("\n\n");

  return truncateText(assembled, maxChars);
}
