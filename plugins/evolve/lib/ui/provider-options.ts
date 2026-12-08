/**
 * Shared client helpers for BB provider/model/reasoning formatting and path/byte display.
 */

import type { useSdk } from "@get-bb/plugin-sdk/app";

export type BbClientSdk = ReturnType<typeof useSdk>;
export type ExecutionOptionsResponse = Awaited<
  ReturnType<BbClientSdk["providers"]["models"]>
>;
export type ProviderModelEntry = ExecutionOptionsResponse["models"][number];

export interface ReasoningOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

const REASONING_ZH_HINT: Record<string, string> = {
  none: "关闭思考",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "极限",
  ultra: "极高",
  ultracode: "深度编程",
};

export function formatReasoningOptionLabel(
  id: string,
  rawLabel?: string | null,
): string {
  const base = rawLabel?.trim() || id;
  const zh = REASONING_ZH_HINT[id.toLowerCase()];
  if (!zh || base.includes(zh)) return base;
  return `${base} (${zh})`;
}

export function resolveReasoningOptions(input: {
  readonly provider?: {
    readonly reasoningLevels?: ReadonlyArray<{
      readonly id: string;
      readonly label?: string;
      readonly description?: string;
    }>;
  } | null;
  readonly selectedModel?: ProviderModelEntry | null;
  readonly defaultModel?: ProviderModelEntry | null;
}): ReasoningOption[] {
  const effectiveModel = input.selectedModel ?? input.defaultModel;
  if (
    effectiveModel &&
    effectiveModel.supportedReasoningEfforts.length > 0
  ) {
    return effectiveModel.supportedReasoningEfforts.map((eff) => ({
      id: eff.reasoningEffort,
      label: formatReasoningOptionLabel(eff.reasoningEffort, eff.label),
      description: eff.description,
    }));
  }
  if (
    input.selectedModel &&
    input.selectedModel.reasoningDiscovery === "known" &&
    input.selectedModel.supportedReasoningEfforts.length === 0
  ) {
    return [];
  }
  if (input.provider?.reasoningLevels?.length) {
    return input.provider.reasoningLevels.map((lvl) => ({
      id: lvl.id,
      label: formatReasoningOptionLabel(lvl.id, lvl.label),
      description: lvl.description,
    }));
  }
  return [];
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

export function shortenHomePath(p: string): string {
  return p.replace(/^\/(?:Users|home)\/[^/]+/u, "~");
}
