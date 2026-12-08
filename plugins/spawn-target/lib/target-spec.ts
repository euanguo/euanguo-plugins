export interface SpawnTargetSpec {
  providerId: string;
  providerName?: string;
  model: string;
  modelDisplayName?: string;
  reasoningLevel?: string | null;
  serviceTier?: string | null;
}

export interface SpawnPreset {
  id: string;
  alias?: string;
  label?: string;
  spec: SpawnTargetSpec;
  pinnedAt: string;
}

export interface RecentSpawnTarget {
  spec: SpawnTargetSpec;
  usedAt: string;
  count: number;
}

export interface CatalogReasoningOption {
  id: string;
  label?: string;
  description?: string;
}

export interface CatalogServiceTierOption {
  id: string;
  label?: string;
  description?: string;
}

export interface CatalogModelEntry {
  id: string;
  model: string;
  displayName: string;
  description: string;
  isDefault: boolean;
  defaultReasoningEffort: string | null;
  supportedReasoningEfforts: CatalogReasoningOption[];
  supportedServiceTiers: CatalogServiceTierOption[];
}

export interface CatalogProviderEntry {
  id: string;
  displayName: string;
  available: boolean;
  supportsServiceTier: boolean;
  fallbackReasoningLevels: CatalogReasoningOption[];
  fallbackServiceTiers: CatalogServiceTierOption[];
  models: CatalogModelEntry[];
  modelLoadError: string | null;
}

export interface SpawnTargetSettingsSnapshot {
  mentionTrigger: "!" | "~" | "both";
  enableSpawnTool: boolean;
  defaultToolPermissionMode: "inherit" | "accept-edits" | "auto" | "full";
  enforceStrictChildSpawn: boolean;
}

export interface SpawnTargetStateSnapshot {
  presets: SpawnPreset[];
  recents: RecentSpawnTarget[];
  settings: SpawnTargetSettingsSnapshot;
}

export const SPAWN_TARGET_MENTION_PROVIDER_ID = "target";
export const SPAWN_TARGET_POPUP_ID = "spawn-target-picker";
export const SPAWN_TARGET_COMMAND_ID = "open-spawn-picker";
export const SPAWN_TARGET_ICON_NAME = "spawn-target-mark";
export const SPAWN_TARGET_TOOL_NAME = "spawn_configured_thread";

const ITEM_ID_PREFIX = "st1_";

function utf8ToBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/u, "");
}

function base64UrlToUtf8(encoded: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/u.test(encoded)) return null;
  const padded = encoded
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(encoded.length / 4) * 4, "=");
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export function normalizeTargetField(
  value: string | null | undefined,
): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function normalizeSpawnTargetSpec(
  spec: SpawnTargetSpec,
): SpawnTargetSpec {
  const reasoningLevel = normalizeTargetField(spec.reasoningLevel);
  const serviceTier = normalizeTargetField(spec.serviceTier);
  return {
    providerId: spec.providerId.trim(),
    ...(spec.providerName?.trim()
      ? { providerName: spec.providerName.trim() }
      : {}),
    model: spec.model.trim(),
    ...(spec.modelDisplayName?.trim()
      ? { modelDisplayName: spec.modelDisplayName.trim() }
      : {}),
    reasoningLevel,
    serviceTier:
      serviceTier && serviceTier !== "default" ? serviceTier : null,
  };
}

export function spawnTargetKey(spec: SpawnTargetSpec): string {
  const normalized = normalizeSpawnTargetSpec(spec);
  return [
    normalized.providerId,
    normalized.model,
    normalized.reasoningLevel ?? "",
    normalized.serviceTier ?? "",
  ].join("\0");
}

export function encodeSpawnTargetItemId(spec: SpawnTargetSpec): string {
  const normalized = normalizeSpawnTargetSpec(spec);
  const payload = JSON.stringify([
    normalized.providerId,
    normalized.model,
    normalized.reasoningLevel ?? "",
    normalized.serviceTier ?? "",
  ]);
  return `${ITEM_ID_PREFIX}${utf8ToBase64Url(payload)}`;
}

export function decodeSpawnTargetItemId(
  itemId: string,
): SpawnTargetSpec | null {
  if (!itemId.startsWith(ITEM_ID_PREFIX)) return null;
  const rawJson = base64UrlToUtf8(itemId.slice(ITEM_ID_PREFIX.length));
  if (!rawJson) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length !== 4) return null;
  const [providerId, model, reasoningLevel, serviceTier] = parsed;
  if (
    typeof providerId !== "string" ||
    typeof model !== "string" ||
    typeof reasoningLevel !== "string" ||
    typeof serviceTier !== "string"
  ) {
    return null;
  }
  const trimmedProvider = providerId.trim();
  const trimmedModel = model.trim();
  if (!trimmedProvider || !trimmedModel) return null;
  return {
    providerId: trimmedProvider,
    model: trimmedModel,
    reasoningLevel: normalizeTargetField(reasoningLevel),
    serviceTier: normalizeTargetField(serviceTier),
  };
}

/**
 * Condenses long routing prefixes for pill readability while keeping channel
 * suffixes and context markers (e.g. `[1m]`, `-gongyi`, `cf-sheapi-cc/`) intact.
 */
export function formatModelShortName(model: string): string {
  let shortened = model.trim();
  shortened = shortened.replace(/^custom:magpie:/u, "");
  shortened = shortened.replace(/^magpie\//u, "");
  shortened = shortened.replace(/^auto\//u, "");
  return shortened || model.trim();
}

export function formatSpawnPillLabel(spec: SpawnTargetSpec): string {
  const normalized = normalizeSpawnTargetSpec(spec);
  const parts = [normalized.providerId, formatModelShortName(normalized.model)];
  if (normalized.reasoningLevel) {
    parts.push(normalized.reasoningLevel);
  }
  if (normalized.serviceTier && normalized.serviceTier !== "default") {
    parts.push(normalized.serviceTier);
  }
  return parts.join(" · ");
}

export function shellQuoteArg(value: string): string {
  if (/^[A-Za-z0-9_./:-]+$/u.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

export function buildSpawnCliCommandHint(spec: SpawnTargetSpec): string {
  const normalized = normalizeSpawnTargetSpec(spec);
  const args = [
    "bb",
    "thread",
    "spawn",
    "--parent-self",
    "--provider",
    shellQuoteArg(normalized.providerId),
    "--model",
    shellQuoteArg(normalized.model),
  ];
  if (normalized.reasoningLevel) {
    args.push("--reasoning-level", shellQuoteArg(normalized.reasoningLevel));
  }
  if (normalized.serviceTier) {
    args.push("--service-tier", shellQuoteArg(normalized.serviceTier));
  }
  args.push("--prompt-file", "-");
  return args.join(" ");
}

export function buildSpawnContextBlock(
  spec: SpawnTargetSpec,
  options: {
    strictChildSpawn: boolean;
    includeNativeTool: boolean;
  },
): string {
  const normalized = normalizeSpawnTargetSpec(spec);
  const label = formatSpawnPillLabel(normalized);
  const cliHint = buildSpawnCliCommandHint(normalized);

  const lines = [
    `[BB Spawn Target — Child Thread Execution Contract]`,
    `Target label in prompt: "${label}"`,
    `Purpose: Execution coordinates for SPAWNING A BB CHILD THREAD (do NOT switch the current parent thread's model).`,
    `- providerId: ${normalized.providerId}`,
    `- model: ${normalized.model}`,
    `- reasoningLevel: ${normalized.reasoningLevel ?? "(provider/model default)"}`,
    ...(normalized.serviceTier
      ? [`- serviceTier: ${normalized.serviceTier}`]
      : []),
    `Execution instructions:`,
  ];

  if (options.includeNativeTool) {
    const toolArgs = {
      providerId: normalized.providerId,
      model: normalized.model,
      ...(normalized.reasoningLevel
        ? { reasoningLevel: normalized.reasoningLevel }
        : {}),
      ...(normalized.serviceTier
        ? { serviceTier: normalized.serviceTier }
        : {}),
      prompt: "<task prompt>",
    };
    lines.push(
      `1. Preferred (if available in session): call \`${SPAWN_TARGET_TOOL_NAME}\` with ${JSON.stringify(toolArgs)}.`,
      `2. CLI equivalent: \`${cliHint}\` (pipe task prompt via stdin).`,
    );
  } else {
    lines.push(
      `1. Run \`${cliHint}\` (pipe task prompt via stdin) to spawn the BB child thread.`,
    );
  }

  if (options.strictChildSpawn) {
    lines.push(
      `3. STRICT: Do NOT substitute your provider's built-in native subagent tool (such as Agent, invoke_subagent, or spawn_agent) for this target—native subagents cannot cross providers or honor these exact BB thread coordinates.`,
    );
  }

  return lines.join("\n");
}
