import { basename } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { isClassBOrchestratorSkill } from "../lib/policy.ts";
import type { KernelPorts } from "../kernel/ports.ts";

/**
 * One read of the live BB catalog for the UI pickers.
 *
 * Every SDK area is optional and every call is wrapped: a harness with a
 * minimal fake `bb`, or a host with no projects yet, returns empty arrays
 * instead of crashing the dialog that only wanted a dropdown.
 */

export interface BbCatalogInput {
  readonly projectId?: string | undefined;
  readonly hostId?: string | undefined;
  readonly repoPath?: string | undefined;
  readonly includeModels?: boolean | undefined;
  readonly includeSkills?: boolean | undefined;
  readonly includeOpenSpec?: boolean | undefined;
  readonly compact?: boolean | undefined;
}

interface EnvLike {
  readonly id: string;
  readonly projectId?: string;
  readonly name?: string | null;
  readonly path?: string | null;
  readonly hostId?: string;
  readonly baseBranch?: string | null;
  readonly status?: string | null;
}
interface ProjectLike {
  readonly id: string;
  readonly name: string;
  readonly sources?: readonly { readonly hostId: string; readonly path: string; readonly isDefault?: boolean }[];
}
interface ProviderLike {
  readonly id: string;
  readonly displayName?: string;
  readonly available?: boolean;
}
interface ModelLike {
  readonly model: string;
  readonly displayName?: string;
  readonly isDefault?: boolean;
  readonly defaultReasoningEffort?: string;
  readonly supportedReasoningEfforts?: readonly unknown[];
}
interface SkillLike {
  readonly name: string;
  readonly description?: string | null;
}
interface CatalogSdk {
  readonly projects?: { readonly list?: (args?: object) => Promise<readonly ProjectLike[]> };
  readonly environments?: { readonly list?: (args: { limit: number; offset?: number }) => Promise<readonly EnvLike[]> };
  readonly hosts?: { readonly list?: () => Promise<readonly { readonly id: string; readonly lifecycle?: { readonly phase?: string } }[]> };
  readonly providers?: {
    readonly list?: (args?: { readonly hostId?: string }) => Promise<readonly ProviderLike[]>;
    readonly models?: (args: { readonly providerId: string; readonly hostId?: string; readonly preferCached?: boolean }) => Promise<{ readonly models?: readonly ModelLike[] }>;
  };
  readonly skills?: {
    readonly list?: (args: { readonly projectId: string; readonly environmentId: string | null }) => Promise<{ readonly skills?: readonly SkillLike[] }>;
  };
}

export type BbCatalogResult = Awaited<ReturnType<typeof readBbCatalog>>;

async function attempt<T>(read: () => Promise<T> | undefined, fallback: T): Promise<T> {
  try {
    return (await read()) ?? fallback;
  } catch {
    return fallback;
  }
}

/** `supportedReasoningEfforts` arrives as strings, `{ reasoningEffort }`, or `{ value }`. */
function reasoningLevelsOf(raw: readonly unknown[] | undefined): string[] {
  const levels: string[] = [];
  for (const entry of raw ?? []) {
    if (typeof entry === "string") { levels.push(entry); continue; }
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as { readonly reasoningEffort?: unknown; readonly value?: unknown };
    const value = record.reasoningEffort ?? record.value;
    if (typeof value === "string" && value.length > 0) levels.push(value);
  }
  return [...new Set(levels)].slice(0, 16);
}

export async function readBbCatalog(bb: BbPluginApi, ports: KernelPorts, input: BbCatalogInput) {
  // `compact` exists because this payload is read by an agent tool with a hard
  // output cap: descriptions and reasoning levels stay off unless asked for.
  const compact = input.compact === true;
  const sdk = ((bb as unknown as { readonly sdk?: CatalogSdk }).sdk ?? {}) as CatalogSdk;
  const listedProjects = await attempt(() => sdk.projects?.list?.({}), []);
  const environments = await attempt(() => sdk.environments?.list?.({ limit: 500 }), []);
  const usable = environments.filter((env) => typeof env.path === "string" && env.path.length > 0 && env.path !== null);

  const projects = listedProjects.slice(0, 500).map((project) => {
    const sources = project.sources ?? [];
    const source = sources.find((entry) => entry.isDefault) ?? sources[0] ?? null;
    return {
      id: project.id,
      name: project.name,
      defaultPath: source?.path ?? null,
      defaultHostId: source?.hostId ?? null,
      environments: usable
        .filter((env) => env.projectId === project.id)
        .slice(0, 200)
        .map((env) => ({
          id: env.id,
          name: env.name ?? basename(String(env.path)),
          path: String(env.path),
          hostId: env.hostId ?? "",
          baseBranch: env.baseBranch ?? null,
          status: env.status ?? null }))
        .filter((env) => env.hostId.length > 0) };
  });

  const hosts = input.hostId ? [] : await attempt(() => sdk.hosts?.list?.(), []);
  const hostId =
    input.hostId ??
    hosts.find((entry) => entry.lifecycle?.phase === "active")?.id ??
    hosts[0]?.id ??
    null;

  const providers: readonly ProviderLike[] =
    input.includeModels === false
      ? []
      : await attempt(
          () => sdk.providers?.list?.(hostId === null ? undefined : { hostId }),
          [],
        );
  const providerEntries = [] as {
    id: string;
    name: string;
    available: boolean;
    models: {
      model: string;
      displayName: string;
      isDefault: boolean;
      reasoningLevels: string[];
      defaultReasoningLevel: string | null;
    }[];
  }[];
  for (const provider of providers.slice(0, 200)) {
    const models = provider.available
      ? await attempt(
        async () => {
        const result = await sdk.providers?.models?.({
              providerId: provider.id,
              ...(hostId === null ? {} : { hostId }),
        preferCached: true,
      });
            return (result?.models ?? []).slice(0, 500).map((model) => ({
              model: model.model,
              displayName: compact ? model.model : model.displayName || model.model,
              isDefault: model.isDefault === true,
              reasoningLevels: compact ? [] : reasoningLevelsOf(model.supportedReasoningEfforts),
        defaultReasoningLevel: compact ? null : model.defaultReasoningEffort || null }));
        },
          [],
        )
      : [];
    providerEntries.push({
      id: provider.id,
      name: provider.displayName || provider.id,
      available: provider.available === true,
      models });
  }

  const skillProjectId = input.projectId ?? projects[0]?.id ?? null;
  const skillEnvironmentId =
    usable.find((env) => env.projectId === skillProjectId && env.id)?.id ?? null;
  const skills =
    input.includeSkills === false || skillProjectId === null
      ? []
      : await attempt(
        async () => {
        const listed = await sdk.skills?.list?.({
              projectId: skillProjectId,
        environmentId: skillEnvironmentId,
      });
        const byName = new Map<string, { name: string; description: string | null; isClassB: boolean }>();
            for (const skill of listed?.skills ?? []) {
        if (byName.has(skill.name)) continue;
              byName.set(skill.name, {
                name: skill.name,
                description: compact ? null : skill.description ?? null,
        isClassB: isClassBOrchestratorSkill(skill.name),
      });
        }
        return [...byName.values()].slice(0, 2000);
        },
          [],
        );

  // A `repoPath` means the caller has a checkout in hand, so an OpenSpec scan
  // is the useful default; `includeOpenSpec: false` still opts out (#P1-7).
  let openspecRoot: string | null = null;
  const openspecChanges =
    input.repoPath !== undefined && input.includeOpenSpec !== false
      ? await attempt(
        async () => {
        const result = await ports.host.openspecOp({
              op: "list",
        repoPath: String(input.repoPath),
      });
            openspecRoot = result.openspecRoot ?? null;
            return (result.changes ?? [])
              .filter((change) => !change.archived)
              .map((change) => change.id)
        .slice(0, 512);
        },
          [],
        )
      : [];

  return {
    projects,
    providers: providerEntries,
    skills,
    openspecChanges,
    ...(openspecRoot === null ? {} : { openspecRoot }) };
}
