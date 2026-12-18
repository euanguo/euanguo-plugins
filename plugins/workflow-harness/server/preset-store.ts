import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import tddBugfixPreset from "../presets/tdd-bugfix.json" with { type: "json" };
import arenaInterrogatePreset from "../presets/arena-interrogate.json" with { type: "json" };
import openspecDeliveryPreset from "../presets/openspec-delivery.json" with { type: "json" };
import researchRfcPreset from "../presets/research-rfc.json" with { type: "json" };
import { canonicalJsonStringify } from "../lib/canonical-json.ts";
import { compileWorkflowSpec, WorkflowSpecSchema, type WorkflowSpec } from "../lib/compile-spec.ts";
import type { PresetScope } from "../lib/domain-types.ts";
import type { WorkflowGraph } from "../lib/graph-ir.ts";
import type { WorkflowHostPort, WorkflowRunRecord } from "../kernel/ports.ts";

/**
 * Four-tier preset store with one physical source of truth per scope.
 * Precedence: builtin < global < project_external < project_repo. Bundled
 * presets are read-only; dynamic runs are promoted explicitly.
 */

export const PRESET_ID_PATTERN = /^[a-z][a-z0-9_-]{0,47}$/u;
const PROJECT_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u;
const MAX_PRESET_BYTES = 2_000_000;

export interface PresetRecord {
  readonly id: string; readonly title: string; readonly description?: string;
  readonly scope: PresetScope; readonly spec: WorkflowSpec; readonly graph: WorkflowGraph;
  readonly graphHash: string; readonly contentHash: string;
  readonly overriddenScopes: readonly PresetScope[]; readonly sourcePath?: string;
}

export interface PresetStore {
  listResolvedPresets(projectKey?: string, repoPath?: string): Promise<readonly PresetRecord[]>;
  getPreset(id: string, options?: { readonly scope?: PresetScope; readonly projectKey?: string; readonly repoPath?: string }): Promise<PresetRecord | null>;
  savePreset(input: {
    readonly id: string; readonly title: string; readonly description?: string;
    readonly scope: PresetScope; readonly spec: WorkflowSpec; readonly overwrite?: boolean;
    readonly projectKey?: string; readonly repoPath?: string;
  }): Promise<{ readonly id: string; readonly scope: PresetScope; readonly savedAt: number }>;
  deletePreset(input: {
    readonly id: string; readonly scope: PresetScope;
    readonly projectKey?: string; readonly repoPath?: string;
  }): Promise<{ readonly deleted: boolean }>;
  promoteRunToPreset(run: Pick<WorkflowRunRecord, "graph">, input: {
    readonly id: string; readonly scope: PresetScope; readonly title: string;
    readonly description?: string; readonly projectKey?: string; readonly repoPath?: string;
  }): Promise<{ readonly id: string; readonly scope: PresetScope; readonly savedAt: number }>;
}

interface LoadedPreset {
  readonly id: string; readonly scope: PresetScope; readonly spec: WorkflowSpec;
  readonly graph: WorkflowGraph; readonly graphHash: string; readonly contentHash: string;
  readonly sourcePath?: string;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
function assertPresetId(id: string): string {
  if (!PRESET_ID_PATTERN.test(id)) throw new Error(`INVALID_PRESET_ID: ${JSON.stringify(id)} must match ${String(PRESET_ID_PATTERN)}`);
  return id;
}
function assertProjectKey(projectKey: string | undefined): string {
  if (!projectKey || !PROJECT_KEY_PATTERN.test(projectKey) || projectKey.includes("..")) {
    throw new Error(`INVALID_PROJECT_KEY: ${JSON.stringify(projectKey ?? null)} cannot name a preset directory`);
  }
  return projectKey;
}
function builtinReadOnlyError(id: string): Error {
  return new Error(`BUILTIN_PRESET_READ_ONLY: preset ${JSON.stringify(id)} is bundled read-only; fork it to global, project_external, or project_repo`);
}
function parsePresetDocument(raw: unknown, fileId?: string): { spec: WorkflowSpec; id: string } {
  let candidate: unknown = raw;
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    if ("spec" in record && !("steps" in record) && !("graph" in record)) candidate = record["spec"];
  }
  const spec = WorkflowSpecSchema.parse(candidate);
  const id = fileId ?? spec.id;
  assertPresetId(id);
  return { spec, id };
}
function loadPreset(id: string, scope: PresetScope, raw: unknown, sourcePath?: string): LoadedPreset {
  const parsed = parsePresetDocument(raw, id);
  const graph = compileWorkflowSpec(parsed.spec);
  return {
    id, scope, spec: parsed.spec, graph,
    graphHash: sha256(canonicalJsonStringify(graph)),
    contentHash: sha256(canonicalJsonStringify(parsed.spec)),
    ...(sourcePath === undefined ? {} : { sourcePath }),
  };
}
function toRecord(loaded: LoadedPreset, overriddenScopes: readonly PresetScope[]): PresetRecord {
  return {
    id: loaded.id, title: loaded.spec.title,
    ...(loaded.spec.description === undefined ? {} : { description: loaded.spec.description }),
    scope: loaded.scope, spec: loaded.spec, graph: loaded.graph,
    graphHash: loaded.graphHash, contentHash: loaded.contentHash,
    overriddenScopes: [...overriddenScopes],
    ...(loaded.sourcePath === undefined ? {} : { sourcePath: loaded.sourcePath }),
  };
}
function builtinTier(): readonly LoadedPreset[] {
  return [
    loadPreset("tdd-bugfix", "builtin", tddBugfixPreset, "builtin:tdd-bugfix"),
    loadPreset("arena-interrogate", "builtin", arenaInterrogatePreset, "builtin:arena-interrogate"),
    loadPreset("openspec-delivery", "builtin", openspecDeliveryPreset, "builtin:openspec-delivery"),
    loadPreset("research-rfc", "builtin", researchRfcPreset, "builtin:research-rfc"),
  ];
}
function readDirectoryTier(directory: string, scope: PresetScope): readonly LoadedPreset[] {
  if (!existsSync(directory)) return [];
  let names: string[];
  try { names = readdirSync(directory).sort(); } catch { return []; }
  const loaded: LoadedPreset[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -".json".length);
    if (!PRESET_ID_PATTERN.test(id)) continue;
    const sourcePath = path.join(directory, name);
    try {
      const raw = readFileSync(sourcePath, "utf8");
      if (raw.length > MAX_PRESET_BYTES) continue;
      loaded.push(loadPreset(id, scope, JSON.parse(raw), sourcePath));
    } catch {
      // A malformed preset file is skipped, never half-loaded.
    }
  }
  return loaded;
}
function normalizeSavedSpec(input: { readonly id: string; readonly title: string; readonly description?: string; readonly spec: WorkflowSpec }): WorkflowSpec {
  const spec = input.spec;
  const description = input.description ?? spec.description;
  return WorkflowSpecSchema.parse({
    schemaVersion: spec.schemaVersion, id: input.id, title: input.title,
    ...(description === undefined ? {} : { description }),
    ...(spec.steps === undefined ? {} : { steps: spec.steps }),
    ...(spec.graph === undefined ? {} : { graph: spec.graph }),
  });
}
function writeJsonAtomic(target: string, content: string): void {
  const directory = path.dirname(target);
  mkdirSync(directory, { recursive: true, mode: 0o755 });
  const temporary = path.join(directory, `.${path.basename(target)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`);
  try {
    writeFileSync(temporary, content, { encoding: "utf8", mode: 0o644 });
    renameSync(temporary, target);
  } catch (error) {
    try { unlinkSync(temporary); } catch { /* already gone */ }
    throw error;
  }
}
function presetPath(dataDir: string, id: string, scope: PresetScope, projectKey?: string): string {
  if (scope === "global") return path.join(dataDir, "presets", `${id}.json`);
  if (scope === "project_external") return path.join(dataDir, "projects", assertProjectKey(projectKey), "presets", `${id}.json`);
  throw new Error(`PRESET_SCOPE_NOT_FILE_BACKED: ${scope}`);
}

export function createPresetStore(options: {
  readonly dataDir: string;
  readonly host: Pick<WorkflowHostPort, "readRepoPresets" | "writeRepoPreset" | "deleteRepoPreset">;
  readonly nowMs?: () => number;
}): PresetStore {
  const { dataDir, host } = options;
  const nowMs = options.nowMs ?? Date.now;

  async function repoPresetTier(repoPath: string | undefined): Promise<readonly LoadedPreset[]> {
    if (!repoPath) return [];
    let entries: Awaited<ReturnType<typeof host.readRepoPresets>>["presets"];
    try { entries = (await host.readRepoPresets({ repoPath })).presets; } catch { return []; }
    const loaded: LoadedPreset[] = [];
    for (const entry of entries) {
      try {
        if (entry.json.length > MAX_PRESET_BYTES) continue;
        loaded.push(loadPreset(entry.id, "project_repo", JSON.parse(entry.json), entry.path));
      } catch {
        // Skip malformed repository presets; a broken file never blocks others.
      }
    }
    return loaded;
  }

  async function listResolvedPresets(projectKey?: string, repoPath?: string): Promise<readonly PresetRecord[]> {
    const tiers: readonly { scope: PresetScope; entries: readonly LoadedPreset[] }[] = [
      { scope: "builtin", entries: builtinTier() },
      { scope: "global", entries: readDirectoryTier(path.join(dataDir, "presets"), "global") },
      { scope: "project_external", entries: projectKey ? readDirectoryTier(path.join(dataDir, "projects", assertProjectKey(projectKey), "presets"), "project_external") : [] },
      { scope: "project_repo", entries: await repoPresetTier(repoPath) },
    ];
    const byId = new Map<string, { loaded: LoadedPreset; scopes: PresetScope[] }>();
    for (const tier of tiers) {
      for (const entry of tier.entries) {
        const current = byId.get(entry.id);
        const scopes = current ? [...current.scopes] : [];
        if (!scopes.includes(tier.scope)) scopes.push(tier.scope);
        byId.set(entry.id, { loaded: entry, scopes });
      }
    }
    return [...byId.entries()].sort(([left], [right]) => left.localeCompare(right))
      .map(([, entry]) => toRecord(entry.loaded, entry.scopes.filter((scope) => scope !== entry.loaded.scope)));
  }

  async function getPreset(id: string, lookup: { readonly scope?: PresetScope; readonly projectKey?: string; readonly repoPath?: string } = {}): Promise<PresetRecord | null> {
    assertPresetId(id);
    if (lookup.scope === undefined) {
      return (await listResolvedPresets(lookup.projectKey, lookup.repoPath)).find((preset) => preset.id === id) ?? null;
    }
    if (lookup.scope === "builtin") {
      const builtin = builtinTier().find((preset) => preset.id === id);
      return builtin ? toRecord(builtin, []) : null;
    }
    if (lookup.scope === "dynamic") return null;
    if (lookup.scope === "global" || lookup.scope === "project_external") {
      const target = presetPath(dataDir, id, lookup.scope, lookup.projectKey);
      if (!existsSync(target)) return null;
      try { return toRecord(loadPreset(id, lookup.scope, JSON.parse(readFileSync(target, "utf8")), target), []); } catch { return null; }
    }
    const found = (await repoPresetTier(lookup.repoPath)).find((preset) => preset.id === id);
    return found ? toRecord(found, []) : null;
  }

  async function savePreset(input: {
    readonly id: string; readonly title: string; readonly description?: string;
    readonly scope: PresetScope; readonly spec: WorkflowSpec; readonly overwrite?: boolean;
    readonly projectKey?: string; readonly repoPath?: string;
  }): Promise<{ readonly id: string; readonly scope: PresetScope; readonly savedAt: number }> {
    const id = assertPresetId(input.id);
    if (input.scope === "builtin") throw builtinReadOnlyError(id);
    if (input.scope === "dynamic") throw new Error("INVALID_PRESET_SCOPE: dynamic presets live only inside a run snapshot");
    const spec = normalizeSavedSpec({
      id, title: input.title, spec: input.spec,
      ...(input.description === undefined ? {} : { description: input.description }),
    });
    compileWorkflowSpec(spec);
    const json = `${JSON.stringify(spec, null, 2)}\n`;
    if (input.scope === "project_repo") {
      if (!input.repoPath) throw new Error("REPO_PATH_REQUIRED: project_repo presets need a repository path");
      const existing = await repoPresetTier(input.repoPath);
      if (existing.some((preset) => preset.id === id) && input.overwrite !== true) {
        throw new Error(`PRESET_EXISTS: preset ${JSON.stringify(id)} already exists in project_repo`);
      }
      await host.writeRepoPreset({ repoPath: input.repoPath, id, json });
      return { id, scope: input.scope, savedAt: nowMs() };
    }
    const target = presetPath(dataDir, id, input.scope, input.projectKey);
    if (existsSync(target) && input.overwrite !== true) {
      throw new Error(`PRESET_EXISTS: preset ${JSON.stringify(id)} already exists in ${input.scope}`);
    }
    writeJsonAtomic(target, json);
    return { id, scope: input.scope, savedAt: nowMs() };
  }

  async function deletePreset(input: {
    readonly id: string; readonly scope: PresetScope;
    readonly projectKey?: string; readonly repoPath?: string;
  }): Promise<{ readonly deleted: boolean }> {
    const id = assertPresetId(input.id);
    if (input.scope === "builtin") throw builtinReadOnlyError(id);
    if (input.scope === "dynamic") return { deleted: false };
    if (input.scope === "project_repo") {
      if (!input.repoPath) throw new Error("REPO_PATH_REQUIRED: project_repo presets need a repository path");
      return host.deleteRepoPreset({ repoPath: input.repoPath, id });
    }
    const target = presetPath(dataDir, id, input.scope, input.projectKey);
    if (!existsSync(target)) return { deleted: false };
    unlinkSync(target);
    return { deleted: true };
  }

  async function promoteRunToPreset(run: Pick<WorkflowRunRecord, "graph">, input: {
    readonly id: string; readonly scope: PresetScope; readonly title: string;
    readonly description?: string; readonly projectKey?: string; readonly repoPath?: string;
  }): Promise<{ readonly id: string; readonly scope: PresetScope; readonly savedAt: number }> {
    const spec = WorkflowSpecSchema.parse({
      schemaVersion: 1, id: input.id, title: input.title,
      ...(input.description === undefined ? {} : { description: input.description }),
      graph: run.graph,
    });
    return savePreset({
      id: input.id, title: input.title, scope: input.scope, spec, overwrite: true,
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.projectKey === undefined ? {} : { projectKey: input.projectKey }),
      ...(input.repoPath === undefined ? {} : { repoPath: input.repoPath }),
    });
  }

  return { listResolvedPresets, getPreset, savePreset, deletePreset, promoteRunToPreset };
}
