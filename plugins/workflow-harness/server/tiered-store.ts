import { existsSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import path from "node:path";
import type { WritablePresetScope } from "../lib/domain-types.ts";
import type { WorkflowHostPort } from "../kernel/ports.ts";
import { writeJsonAtomic } from "./atomic-json.ts";
import { assertProjectKey, assertStoreId, STORE_ID_PATTERN } from "./store-paths.ts";

/** Four-tier file/repo document store shared by presets and node packs. */
export type TieredScope = "builtin" | "global" | "project_external" | "project_repo";

const MAX_DOC_BYTES = 2_000_000;

export interface TieredStoreConfig<T extends { readonly id: string; readonly scope: TieredScope }> {
  readonly dataDir: string;
  readonly folder: "presets" | "node-packs";
  readonly repoSubdir?: "node-packs";
  readonly host: Pick<WorkflowHostPort, "readRepoPresets" | "writeRepoPreset" | "deleteRepoPreset">;
  readonly nowMs: () => number;
  readonly idErrorCode: string;
  readonly readOnlyError: (id: string) => Error;
  readonly existsErrorCode: string;
  readonly entityLabel: string;
  readonly builtins: () => readonly T[];
  readonly load: (id: string, scope: TieredScope, raw: unknown, sourcePath?: string) => T;
  readonly withOverridden: (entry: T, scopes: readonly TieredScope[]) => T;
}

export function createTieredStore<T extends { readonly id: string; readonly scope: TieredScope }>(
  config: TieredStoreConfig<T>,
) {
  const { dataDir, folder, repoSubdir, host, nowMs } = config;
  const assertId = (id: string) => assertStoreId(id, STORE_ID_PATTERN, config.idErrorCode);
  const filePath = (id: string, scope: "global" | "project_external", projectKey?: string) =>
    scope === "global"
      ? path.join(dataDir, folder, `${id}.json`)
      : path.join(dataDir, "projects", assertProjectKey(projectKey), folder, `${id}.json`);

  function readDirectoryTier(directory: string, scope: TieredScope): readonly T[] {
    if (!existsSync(directory)) return [];
    let names: string[];
    try { names = readdirSync(directory).sort(); } catch { return []; }
    const loaded: T[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const id = name.slice(0, -".json".length);
      if (!STORE_ID_PATTERN.test(id)) continue;
      const sourcePath = path.join(directory, name);
      try {
        const raw = readFileSync(sourcePath, "utf8");
        if (raw.length > MAX_DOC_BYTES) continue;
        loaded.push(config.load(id, scope, JSON.parse(raw), sourcePath));
      } catch { /* skip malformed file */ }
    }
    return loaded;
  }

  async function repoTier(repoPath: string | undefined): Promise<readonly T[]> {
    if (!repoPath) return [];
    let entries: Awaited<ReturnType<typeof host.readRepoPresets>>["presets"];
    try {
      entries = (await host.readRepoPresets({
        repoPath, ...(repoSubdir === undefined ? {} : { subdir: repoSubdir }),
      })).presets;
    } catch { return []; }
    const loaded: T[] = [];
    for (const entry of entries) {
      try {
        if (entry.json.length > MAX_DOC_BYTES) continue;
        loaded.push(config.load(entry.id, "project_repo", JSON.parse(entry.json), entry.path));
      } catch { /* skip malformed repo document */ }
    }
    return loaded;
  }

  async function list(projectKey?: string, repoPath?: string): Promise<readonly T[]> {
    const tiers: readonly { scope: TieredScope; entries: readonly T[] }[] = [
      { scope: "builtin", entries: config.builtins() },
      { scope: "global", entries: readDirectoryTier(path.join(dataDir, folder), "global") },
      { scope: "project_external", entries: projectKey
        ? readDirectoryTier(path.join(dataDir, "projects", assertProjectKey(projectKey), folder), "project_external")
        : [] },
      { scope: "project_repo", entries: await repoTier(repoPath) },
    ];
    const byId = new Map<string, { entry: T; scopes: TieredScope[] }>();
    for (const tier of tiers) {
      for (const entry of tier.entries) {
        const current = byId.get(entry.id);
        const scopes = current ? [...current.scopes] : [];
        if (!scopes.includes(tier.scope)) scopes.push(tier.scope);
        byId.set(entry.id, { entry, scopes });
      }
    }
    return [...byId.values()]
      .sort((left, right) => left.entry.id.localeCompare(right.entry.id))
      .map(({ entry, scopes }) => config.withOverridden(entry, scopes.filter((scope) => scope !== entry.scope)));
  }

  async function get(
    id: string,
    lookup: { readonly scope?: TieredScope; readonly projectKey?: string; readonly repoPath?: string } = {},
  ): Promise<T | null> {
    assertId(id);
    if (lookup.scope === undefined) {
      return (await list(lookup.projectKey, lookup.repoPath)).find((entry) => entry.id === id) ?? null;
    }
    if (lookup.scope === "builtin") return config.builtins().find((entry) => entry.id === id) ?? null;
    if (lookup.scope === "project_repo") {
      return (await repoTier(lookup.repoPath)).find((entry) => entry.id === id) ?? null;
    }
    const target = filePath(id, lookup.scope, lookup.projectKey);
    if (!existsSync(target)) return null;
    try { return config.load(id, lookup.scope, JSON.parse(readFileSync(target, "utf8")), target); } catch { return null; }
  }

  async function write(input: {
    readonly id: string; readonly scope: WritablePresetScope; readonly json: string;
    readonly overwrite?: boolean; readonly projectKey?: string; readonly repoPath?: string;
  }): Promise<{ readonly id: string; readonly scope: WritablePresetScope; readonly savedAt: number }> {
    const id = assertId(input.id);
    if (input.scope === "project_repo") {
      if (!input.repoPath) throw new Error(`REPO_PATH_REQUIRED: project_repo ${config.entityLabel}s need a repository path`);
      if ((await repoTier(input.repoPath)).some((entry) => entry.id === id) && input.overwrite !== true) {
        throw new Error(`${config.existsErrorCode}: ${config.entityLabel} ${JSON.stringify(id)} already exists in project_repo`);
      }
      await host.writeRepoPreset({
        repoPath: input.repoPath, id, json: input.json,
        ...(repoSubdir === undefined ? {} : { subdir: repoSubdir }),
      });
      return { id, scope: input.scope, savedAt: nowMs() };
    }
    const target = filePath(id, input.scope, input.projectKey);
    if (existsSync(target) && input.overwrite !== true) {
      throw new Error(`${config.existsErrorCode}: ${config.entityLabel} ${JSON.stringify(id)} already exists in ${input.scope}`);
    }
    writeJsonAtomic(target, input.json);
    return { id, scope: input.scope, savedAt: nowMs() };
  }

  async function remove(input: {
    readonly id: string; readonly scope: WritablePresetScope;
    readonly projectKey?: string; readonly repoPath?: string;
  }): Promise<{ readonly deleted: boolean }> {
    const id = assertId(input.id);
    if (input.scope === "project_repo") {
      if (!input.repoPath) throw new Error(`REPO_PATH_REQUIRED: project_repo ${config.entityLabel}s need a repository path`);
      return host.deleteRepoPreset({
        repoPath: input.repoPath, id,
        ...(repoSubdir === undefined ? {} : { subdir: repoSubdir }),
      });
    }
    const target = filePath(id, input.scope, input.projectKey);
    if (!existsSync(target)) return { deleted: false };
    unlinkSync(target);
    return { deleted: true };
  }

  return { assertId, list, get, write, remove };
}
