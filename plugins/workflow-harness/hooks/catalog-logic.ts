import type {
  ModelCandidate, TierScope, UiOnlyLockKind, WritableScope,
} from "../lib/domain-types.ts";
import type {
  CatalogModelView, CatalogProjectView, CatalogProviderView, CatalogSkillView,
} from "./use-workflow-data.ts";

/** Pure catalog vocabulary and picker logic shared by Wave-1 Settings and Wave-2 UI. */

export const UI_ONLY_LOCK_LABELS: Record<UiOnlyLockKind, string> = {
  p0_waiver: "P0 豁免必须界面确认",
  policy_relaxation: "策略放宽必须界面确认",
  delivery_signoff: "交付签收需界面确认（可选）",
};

export function uiOnlyLockLabel(kind: string | null | undefined): string {
  return kind !== null && kind !== undefined && kind in UI_ONLY_LOCK_LABELS
    ? UI_ONLY_LOCK_LABELS[kind as UiOnlyLockKind]
    : "界面确认";
}

export function candidateMatchesProvider(
  candidate: ModelCandidate,
  providers: readonly CatalogProviderView[],
): boolean {
  if (providers.length === 0) return true;
  const provider = providers.find((entry) => entry.id === candidate.providerId);
  if (!provider?.available) return false;
  if (provider.models.length === 0) return true;
  return provider.models.some((entry) =>
    entry.model === candidate.model ||
    entry.model.endsWith(`/${candidate.model}`) ||
    entry.model.endsWith(`:${candidate.model}`));
}

export const TIER_SCOPE_LABELS: Record<TierScope, { label: string; variant: "default" | "secondary" | "outline" | "destructive" }> = {
  builtin: { label: "内置", variant: "outline" },
  global: { label: "全局", variant: "secondary" },
  project_external: { label: "项目外置", variant: "default" },
  project_repo: { label: "项目仓内", variant: "destructive" },
};

export const WRITABLE_SCOPES: readonly { scope: WritableScope }[] = [
  { scope: "global" },
  { scope: "project_external" },
  { scope: "project_repo" },
];

export const ALL_PROJECTS = "__all__";
export const CUSTOM_VALUE = "__custom__";
export const NO_VALUE = "__none__";
export const REASONING_LEVELS = ["none", "low", "medium", "high", "xhigh", "max"] as const;

export type CatalogEnvironmentView = CatalogProjectView["environments"][number];
export type { CatalogModelView, CatalogProjectView, CatalogProviderView, CatalogSkillView };

export function projectById(projects: readonly CatalogProjectView[], id: string | null | undefined) {
  return projects.find((project) => project.id === id) ?? null;
}

export function environmentById(project: CatalogProjectView | null, id: string | null | undefined) {
  return project?.environments.find((env) => env.id === id) ?? null;
}

export function defaultEnvironmentOf(project: CatalogProjectView | null): CatalogEnvironmentView | null {
  return project?.environments.find((env) => env.status === null || env.status === "ready")
    ?? project?.environments[0] ?? null;
}

export function addableSkills(
  skills: readonly CatalogSkillView[],
  selected: readonly string[],
): readonly CatalogSkillView[] {
  return skills.filter((skill) => !skill.isClassB && !selected.includes(skill.name));
}

export function reasoningLevelsFor(model: CatalogModelView | null): readonly string[] {
  return model !== null && model.reasoningLevels.length > 0 ? model.reasoningLevels : REASONING_LEVELS;
}

export function defaultModelOf(provider: CatalogProviderView | null): CatalogModelView | null {
  return provider?.models.find((model) => model.isDefault) ?? provider?.models[0] ?? null;
}

export function isReasoningLevel(value: string | null | undefined): boolean {
  return value !== null && value !== undefined && (REASONING_LEVELS as readonly string[]).includes(value);
}

export function defaultCandidateOf(provider: CatalogProviderView | null): ModelCandidate {
  const model = defaultModelOf(provider);
  return {
    providerId: provider?.id ?? "",
    model: model?.model ?? "",
    ...(isReasoningLevel(model?.defaultReasoningLevel)
      ? { reasoningLevel: model?.defaultReasoningLevel as ModelCandidate["reasoningLevel"] }
      : {}),
  };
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
