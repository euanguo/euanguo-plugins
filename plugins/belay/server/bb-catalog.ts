import { basename } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { BelayCatalogOutput } from "../lib/bb-domain.ts";

/** Defensive read of live BB projects, providers/models, and skills for UI pickers and agent tools. */
export interface BelayCatalogInput {
  readonly projectId?: string | undefined;
  readonly threadId?: string | undefined;
  readonly hostId?: string | undefined;
  readonly sections?: readonly ("projects" | "providers" | "skills")[] | undefined;
  readonly query?: string | undefined;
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
  readonly sources?: readonly {
    readonly hostId: string;
    readonly path: string;
    readonly isDefault?: boolean;
  }[];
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
  readonly threads?: {
    readonly get?: (args: { readonly threadId: string }) => Promise<{
      readonly projectId?: string | null;
      readonly environmentId?: string | null;
    }>;
  };
  readonly projects?: { readonly list?: (args?: object) => Promise<readonly ProjectLike[]> };
  readonly environments?: {
    readonly list?: (args: { limit: number; offset?: number }) => Promise<readonly EnvLike[]>;
  };
  readonly hosts?: {
    readonly list?: () => Promise<
      readonly { readonly id: string; readonly lifecycle?: { readonly phase?: string } }[]
    >;
  };
  readonly providers?: {
    readonly list?: (args?: { readonly hostId?: string }) => Promise<readonly ProviderLike[]>;
    readonly models?: (args: {
      readonly providerId: string;
      readonly hostId?: string;
      readonly preferCached?: boolean;
    }) => Promise<{ readonly models?: readonly ModelLike[] }>;
  };
  readonly skills?: {
    readonly list?: (args: {
      readonly projectId: string;
      readonly environmentId: string | null;
    }) => Promise<{ readonly skills?: readonly SkillLike[] }>;
  };
}

async function attempt<T>(read: () => Promise<T> | undefined, fallback: T): Promise<T> {
  try {
    return (await read()) ?? fallback;
  } catch {
    return fallback;
  }
}

function reasoningLevelsOf(raw: readonly unknown[] | undefined): string[] {
  const levels: string[] = [];
  for (const entry of raw ?? []) {
    if (typeof entry === "string") {
      levels.push(entry);
      continue;
    }
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as { readonly reasoningEffort?: unknown; readonly value?: unknown };
    const value = record.reasoningEffort ?? record.value;
    if (typeof value === "string" && value.length > 0) levels.push(value);
  }
  return [...new Set(levels)].slice(0, 16);
}

export async function readBelayCatalog(
  bb: BbPluginApi,
  input: BelayCatalogInput = {},
): Promise<BelayCatalogOutput> {
  const compact = input.compact === true;
  const wants = (section: "projects" | "providers" | "skills") =>
    input.sections === undefined || input.sections.includes(section);
  const wantsProjects = wants("projects");
  const wantsProviders = wants("providers");
  const wantsSkills = wants("skills");
  const sdk = ((bb as unknown as { readonly sdk?: CatalogSdk }).sdk ?? {}) as CatalogSdk;
  const needle = input.query?.trim().toLowerCase();

  const needProjects = wantsProjects || (wantsSkills && input.projectId === undefined);
  const listedProjects = needProjects ? await attempt(() => sdk.projects?.list?.({}), []) : [];
  const environments = wantsProjects
    ? await attempt(() => sdk.environments?.list?.({ limit: 500 }), [])
    : [];
  const usable = environments.filter(
    (env) => typeof env.path === "string" && env.path.length > 0,
  );

  const mappedProjects = listedProjects.slice(0, 200).map((project) => {
    const sources = project.sources ?? [];
    const source = sources.find((entry) => entry.isDefault) ?? sources[0] ?? null;
    return {
      id: project.id,
      name: project.name,
      defaultPath: source?.path ?? null,
      defaultHostId: source?.hostId ?? null,
      environments: usable
        .filter((env) => env.projectId === project.id)
        .slice(0, 100)
        .map((env) => ({
          id: env.id,
          name: env.name ?? basename(String(env.path)),
          path: String(env.path),
          hostId: env.hostId ?? "",
          baseBranch: env.baseBranch ?? null,
          status: env.status ?? null,
        }))
        .filter((env) => env.hostId.length > 0),
    };
  });
  const projects = wantsProjects
    ? compact && input.projectId !== undefined
      ? mappedProjects.filter((project) => project.id === input.projectId)
      : mappedProjects
    : [];

  const listedHosts = !input.hostId && wantsProviders
    ? await attempt(() => sdk.hosts?.list?.(), [])
    : [];
  const activeHosts = listedHosts.some((h) => h.lifecycle?.phase !== undefined)
    ? listedHosts.filter((h) => h.lifecycle?.phase === "active")
    : listedHosts;
  const hostId = input.hostId ?? (activeHosts.length === 1 ? activeHosts[0]?.id ?? null : null);

  const providers: BelayCatalogOutput["providers"] = [];
  if (wantsProviders) {
    const listedProviders = await attempt(
      () => sdk.providers?.list?.(hostId === null ? undefined : { hostId }),
      [],
    );
    for (const provider of listedProviders.slice(0, 100)) {
      const models = provider.available
        ? await attempt(async () => {
            const result = await sdk.providers?.models?.({
              providerId: provider.id,
              ...(hostId === null ? {} : { hostId }),
              preferCached: true,
            });
            return (result?.models ?? [])
              .filter(
                (model) =>
                  !needle ||
                  model.model.toLowerCase().includes(needle) ||
                  (model.displayName ?? "").toLowerCase().includes(needle),
              )
              .slice(0, 200)
              .map((model) => ({
                model: model.model,
                displayName: compact ? model.model : model.displayName || model.model,
                isDefault: model.isDefault === true,
                reasoningLevels: compact ? [] : reasoningLevelsOf(model.supportedReasoningEfforts),
                defaultReasoningLevel: compact ? null : model.defaultReasoningEffort || null,
              }));
          }, [])
        : [];
      if (needle && models.length === 0) continue;
      providers.push({
        id: provider.id,
        name: provider.displayName || provider.id,
        available: provider.available === true,
        models,
      });
    }
  }

  const skillProjectId = input.projectId ?? listedProjects[0]?.id ?? null;
  const skillEnvId = usable.find((env) => env.projectId === skillProjectId)?.id ?? null;
  const skills =
    wantsSkills && skillProjectId !== null
      ? await attempt(async () => {
          const listed = await sdk.skills?.list?.({
            projectId: skillProjectId,
            environmentId: skillEnvId,
          });
          const seen = new Set<string>();
          const out: { name: string; description: string | null }[] = [];
          for (const skill of listed?.skills ?? []) {
            if (seen.has(skill.name)) continue;
            if (
              needle &&
              !skill.name.toLowerCase().includes(needle) &&
              !(skill.description ?? "").toLowerCase().includes(needle)
            ) {
              continue;
            }
            seen.add(skill.name);
            out.push({
              name: skill.name,
              description: compact ? null : (skill.description ?? null),
            });
          }
          return out.slice(0, 1000);
        }, [])
      : [];

  const activeEnvironmentId =
    input.threadId && sdk.threads?.get
      ? await attempt(async () => (await sdk.threads?.get?.({ threadId: input.threadId ?? "" }))?.environmentId ?? null, null)
      : null;

  return {
    projects,
    providers,
    skills,
    ...(activeEnvironmentId !== null ? { activeEnvironmentId } : {}),
  };
}
