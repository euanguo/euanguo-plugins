import type { BelayCatalogOutput } from "../lib/bb-domain.ts";
import type { BlockingSeverity, SeatProfile } from "../lib/bb-policy.ts";
import type { SkillAuditFinding } from "../belay-core/domain/index.ts";
import type { z } from "zod";
import type { detectProjectGatesOutputSchema, listedSkillSummarySchema } from "../lib/host-schemas.ts";

/** Pure catalog vocabulary and picker helpers shared by Workbench, Skills, Composer, and Settings. */

export type CatalogProjectView = BelayCatalogOutput["projects"][number];
export type CatalogEnvironmentView = CatalogProjectView["environments"][number];
export type CatalogProviderView = BelayCatalogOutput["providers"][number];
export type CatalogModelView = CatalogProviderView["models"][number];
export type CatalogSkillView = BelayCatalogOutput["skills"][number];
export type ListedSkillSummary = z.infer<typeof listedSkillSummarySchema>;
export type DetectedGatesOutput = z.infer<typeof detectProjectGatesOutputSchema>;

export const SKILL_SOURCE_LABELS: Readonly<
  Record<ListedSkillSummary["source"], { readonly label: string; readonly variant: "default" | "secondary" | "outline" | "destructive" }>
> = {
  repo_agents: { label: "项目仓内", variant: "default" },
  global_agents: { label: "全局目录", variant: "secondary" },
  lockfile: { label: "锁文件", variant: "outline" },
  host_registry: { label: "宿主注册", variant: "outline" },
  builtin: { label: "内置", variant: "outline" },
};

export const BLOCKING_SEVERITY_OPTIONS: readonly { readonly value: BlockingSeverity; readonly label: string }[] = [
  { value: "P0", label: "P0（仅最高危阻断）" },
  { value: "P1", label: "P1（P0 + P1 阻断）" },
  { value: "P2", label: "P2（P0 + P1 + P2 阻断）" },
];

export const ALL_PROJECTS = "__all__";
export const CUSTOM_VALUE = "__custom__";
export const NO_VALUE = "__none__";
export const REASONING_LEVELS = ["none", "low", "medium", "high", "xhigh", "max"] as const;

export function projectById(
  projects: readonly CatalogProjectView[],
  id: string | null | undefined,
): CatalogProjectView | null {
  return projects.find((project) => project.id === id) ?? null;
}

export function reasoningLevelsFor(model: CatalogModelView | null): readonly string[] {
  return model !== null && model.reasoningLevels.length > 0 ? model.reasoningLevels : REASONING_LEVELS;
}

export function defaultModelOf(provider: CatalogProviderView | null): CatalogModelView | null {
  return provider?.models.find((model) => model.isDefault) ?? provider?.models[0] ?? null;
}

export function defaultCandidateOf(provider: CatalogProviderView | null): {
  readonly providerId: string;
  readonly model: string;
  readonly reasoningLevel?: string;
} {
  const model = defaultModelOf(provider);
  return {
    providerId: provider?.id ?? "",
    model: model?.model ?? "",
    ...(model?.defaultReasoningLevel ? { reasoningLevel: model.defaultReasoningLevel } : {}),
  };
}

export function profileMatchesProvider(
  profile: Pick<SeatProfile, "providerId" | "model">,
  providers: readonly CatalogProviderView[],
): boolean {
  if (providers.length === 0 || profile.model === "auto") return true;
  const provider = providers.find((entry) => entry.id === profile.providerId);
  if (!provider?.available) return false;
  if (provider.models.length === 0) return true;
  return provider.models.some(
    (entry) =>
      entry.model === profile.model ||
      entry.model.endsWith(`/${profile.model}`) ||
      entry.model.endsWith(`:${profile.model}`),
  );
}

export function gateCommandsText(commands: readonly string[] | undefined): string {
  return (commands ?? []).join("\n");
}

export function parseGateCommands(text: string): string[] {
  const seen = new Set<string>();
  const commands: string[] = [];
  for (const line of text.split("\n")) {
    const command = line.trim();
    if (command.length === 0 || seen.has(command)) continue;
    seen.add(command);
    commands.push(command);
    if (commands.length >= 32) break;
  }
  return commands;
}

export function stringListText(items: readonly string[] | undefined): string {
  return (items ?? []).join("\n");
}

export function parseStringList(text: string, maxItems = 64): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of text.split(/[,\n]/u)) {
    const value = line.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function parseDetectedGates(output: DetectedGatesOutput): {
  readonly fast: string[];
  readonly milestone: string[];
  readonly holdout: string[];
  readonly sources: string[];
} {
  const buckets = {
    fast: [] as string[],
    milestone: [] as string[],
    holdout: [] as string[],
  };
  const sources = new Set<string>();
  for (const entry of output.gates) {
    sources.add(entry.source);
    for (const cmd of entry.commands) {
      if (!buckets[entry.tier].includes(cmd) && buckets[entry.tier].length < 32) {
        buckets[entry.tier].push(cmd);
      }
    }
  }
  return { ...buckets, sources: [...sources] };
}

export function countSkillFindings(findings: readonly SkillAuditFinding[]): {
  readonly errors: number;
  readonly warns: number;
  readonly total: number;
} {
  let errors = 0;
  let warns = 0;
  for (const finding of findings) {
    if (finding.severity === "error") errors += 1;
    else warns += 1;
  }
  return { errors, warns, total: errors + warns };
}
