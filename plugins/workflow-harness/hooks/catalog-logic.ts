import type {
  HumanGateKind, ModelCandidate, PresetScope, WritablePresetScope,
} from "../lib/domain-types.ts";
import type {
  CatalogModelView, CatalogProjectView, CatalogProviderView, CatalogSkillView,
} from "./use-workflow-data.ts";

/**
 * Pure catalog vocabulary and picker logic, kept out of the `.tsx` so it can be
 * unit-tested without a renderer: gate/preset labels, project and environment
 * resolution, and the one-line-per-command gate text format. It types against
 * the contract-derived views, so the labels cannot drift from the RPC surface.
 */

/** One vocabulary for gate kinds so no raw enum string leaks into the UI. */
export const GATE_KIND_LABELS: Record<HumanGateKind, string> = {
  approve_graph: "图审批", approval: "人工审批", clarification: "信息澄清",
  p0_waiver: "P0 豁免", dispute: "争议仲裁", delivery_signoff: "交付签收",
  input_form: "表单填写" };

/** Safe for a payload whose gate kind is still a plain string. */
export function gateKindLabel(kind: string | null | undefined): string {
  return kind !== null && kind !== undefined && kind in GATE_KIND_LABELS
    ? GATE_KIND_LABELS[kind as HumanGateKind]
    : "人工确认";
}

/**
 * A cascade row is healthy when its provider is live and the model is in that
 * provider's catalog — exactly, or as a vendor-prefixed / `provider:model` id
 * (#P0-3). An empty catalog, or no catalog at all, cannot refute a row.
 */
export function candidateMatchesProvider(
  candidate: ModelCandidate,
  providers: readonly CatalogProviderView[],
): boolean {
  if (providers.length === 0) return true;
  const provider = providers.find((entry) => entry.id === candidate.providerId);
  if (!provider?.available) return false;
  if (provider.models.length === 0) return true;
  return provider.models.some((entry) => entry.model === candidate.model ||
    entry.model.endsWith(`/${candidate.model}`) || entry.model.endsWith(`:${candidate.model}`));
}

export const PRESET_SCOPE_LABELS: Record<PresetScope, { label: string; variant: "default" | "secondary" | "outline" | "destructive" }> = {
  builtin: { label: "内置", variant: "outline" },
  global: { label: "全局", variant: "secondary" },
  project_external: { label: "项目外置", variant: "default" },
  project_repo: { label: "项目仓内", variant: "destructive" },
  dynamic: { label: "动态", variant: "outline" } };

/** Scopes a person may write; `builtin` and `dynamic` are read-only here. */
export const WRITABLE_SCOPES: readonly { scope: WritablePresetScope }[] = [
  { scope: "global" }, { scope: "project_external" }, { scope: "project_repo" },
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

/** The environment a switch to this project should land on. */
export function defaultEnvironmentOf(project: CatalogProjectView | null): CatalogEnvironmentView | null {
  return project?.environments.find((env) => env.status === null || env.status === "ready")
    ?? project?.environments[0] ?? null;
}

/** Leaf skills only: an orchestrator skill on a leaf node would recurse. */
export function addableSkills(
  skills: readonly CatalogSkillView[],
  selected: readonly string[],
): readonly CatalogSkillView[] {
  return skills.filter((skill) => !skill.isClassB && !selected.includes(skill.name));
}

/** The reasoning levels a model declares, or the engine-wide fallback list. */
export function reasoningLevelsFor(model: CatalogModelView | null): readonly string[] {
  return model !== null && model.reasoningLevels.length > 0 ? model.reasoningLevels : REASONING_LEVELS;
}

/** The default model a provider switch should select. */
export function defaultModelOf(provider: CatalogProviderView | null): CatalogModelView | null {
  return provider?.models.find((model) => model.isDefault) ?? provider?.models[0] ?? null;
}

/** True only for a level the engine actually accepts. */
export function isReasoningLevel(value: string | null | undefined): boolean {
  return value !== null && value !== undefined && (REASONING_LEVELS as readonly string[]).includes(value);
}

/**
 * The candidate a picker should prefill: a provider's default model and its
 * declared reasoning level, with an undeclared level dropped rather than
 * written as an invalid one.
 */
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

/** Gate commands are edited as one command per line. */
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
