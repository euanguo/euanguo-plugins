import { useEffect, useState } from "react";
import { useSdk } from "@get-bb/plugin-sdk/app";

export interface ProviderOption {
  readonly id: string;
  readonly name: string;
}

export interface ModelOption {
  readonly id: string;
  readonly name: string;
  readonly reasoningLevels: readonly string[];
}

function readProviderList(raw: unknown): ProviderOption[] {
  const entries = Array.isArray(raw)
    ? raw
    : typeof raw === "object" && raw !== null && Array.isArray((raw as { providers?: unknown }).providers)
      ? ((raw as { providers: unknown[] }).providers)
      : [];
  const out: ProviderOption[] = [];
  for (const item of entries) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id : typeof rec.providerId === "string" ? rec.providerId : null;
    if (!id) continue;
    if (rec.enabled === false) continue;
    const name =
      typeof rec.displayName === "string" && rec.displayName.trim().length > 0
        ? rec.displayName.trim()
        : typeof rec.name === "string" && rec.name.trim().length > 0
          ? rec.name.trim()
          : id;
    out.push({ id, name });
  }
  return out;
}

function readModelList(raw: unknown): ModelOption[] {
  const entries = Array.isArray(raw)
    ? raw
    : typeof raw === "object" && raw !== null && Array.isArray((raw as { models?: unknown }).models)
      ? ((raw as { models: unknown[] }).models)
      : [];
  const out: ModelOption[] = [];
  for (const item of entries) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id : typeof rec.slug === "string" ? rec.slug : null;
    if (!id) continue;
    const name =
      typeof rec.displayName === "string" && rec.displayName.trim().length > 0
        ? rec.displayName.trim()
        : typeof rec.name === "string" && rec.name.trim().length > 0
          ? rec.name.trim()
          : id;
    const rawLevels = Array.isArray(rec.reasoningLevels)
      ? rec.reasoningLevels
      : Array.isArray(rec.supportedReasoningLevels)
        ? rec.supportedReasoningLevels
        : [];
    const reasoningLevels = rawLevels
      .map((entry) =>
        typeof entry === "string"
          ? entry
          : typeof entry === "object" && entry !== null && typeof (entry as { id?: unknown }).id === "string"
            ? (entry as { id: string }).id
            : null,
      )
      .filter((value): value is string => value !== null && value.length > 0);
    out.push({ id, name, reasoningLevels });
  }
  return out;
}

export function useProviderCatalog(selectedProvider: string | null, enabled = true) {
  const sdk = useSdk();
  const [providers, setProviders] = useState<readonly ProviderOption[]>([]);
  const [models, setModels] = useState<readonly ModelOption[]>([]);
  const [loadingProviders, setLoadingProviders] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setLoadingProviders(true);
    void sdk.providers
      .list({})
      .then((res) => {
        if (!cancelled) setProviders(readProviderList(res));
      })
      .catch(() => {
        if (!cancelled) setProviders([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingProviders(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, sdk]);

  useEffect(() => {
    if (!enabled || !selectedProvider) {
      setModels([]);
      return;
    }
    let cancelled = false;
    setLoadingModels(true);
    void sdk.providers
      .models({ providerId: selectedProvider })
      .then((res) => {
        if (!cancelled) setModels(readModelList(res));
      })
      .catch(() => {
        if (!cancelled) setModels([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingModels(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, sdk, selectedProvider]);

  return { providers, models, loadingProviders, loadingModels };
}
