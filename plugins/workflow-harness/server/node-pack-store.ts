import { existsSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import path from "node:path";
import codeReviewPack from "../node-packs/code-review.json" with { type: "json" };
import parallelResearchPack from "../node-packs/parallel-research.json" with { type: "json" };
import potetoArchitectPack from "../node-packs/poteto-architect.json" with { type: "json" };
import potetoSimplifyPack from "../node-packs/poteto-simplify.json" with { type: "json" };
import researchPack from "../node-packs/research.json" with { type: "json" };
import type { WritablePresetScope } from "../lib/domain-types.ts";
import type { WorkflowHostPort } from "../kernel/ports.ts";
import {
  assertNodePackAtomicSkills, type NodePackExecutionMode, type NodePackNode, type NodePackScope,
  type WorkflowNodePack, WorkflowNodePackSchema,
} from "../lib/node-pack.ts";
import { writeJsonAtomic } from "./atomic-json.ts";
import { assertProjectKey, assertStoreId, STORE_ID_PATTERN } from "./store-paths.ts";

/** Four-tier single-node skill packs: builtin < global < project_external < project_repo. */

const MAX_PACK_BYTES = 2_000_000;

export interface NodePackRecord {
  readonly id: string; readonly title: string; readonly description?: string;
  readonly scope: NodePackScope; readonly executionMode: NodePackExecutionMode;
  readonly node: NodePackNode; readonly overriddenScopes: readonly NodePackScope[];
  readonly sourcePath?: string;
}

export interface NodePackLookup {
  readonly scope?: NodePackScope; readonly projectKey?: string; readonly repoPath?: string;
}

export interface NodePackStore {
  listResolvedNodePacks(projectKey?: string, repoPath?: string): Promise<readonly NodePackRecord[]>;
  getNodePack(id: string, lookup?: NodePackLookup): Promise<NodePackRecord | null>;
  saveNodePack(input: {
    readonly id: string; readonly title: string; readonly description?: string;
    readonly scope: WritablePresetScope; readonly executionMode: NodePackExecutionMode;
    readonly node: NodePackNode; readonly overwrite?: boolean;
    readonly projectKey?: string; readonly repoPath?: string;
  }): Promise<{ readonly id: string; readonly scope: WritablePresetScope; readonly savedAt: number }>;
  deleteNodePack(input: {
    readonly id: string; readonly scope: WritablePresetScope;
    readonly projectKey?: string; readonly repoPath?: string;
  }): Promise<{ readonly deleted: boolean }>;
}

/** `builtin` is bundled read-only and `dynamic` has no file: neither writes. */
function assertWritableScope(scope: string): WritablePresetScope {
  if (scope === "global" || scope === "project_external" || scope === "project_repo") return scope;
  if (scope === "builtin") {
    throw new Error("BUILTIN_NODE_PACK_READ_ONLY: builtin packs are bundled read-only; fork to global, project_external, or project_repo");
  }
  throw new Error(`INVALID_NODE_PACK_SCOPE: ${JSON.stringify(scope)} is not writable`);
}

/** The filename is the identity; a document's own `id` may not disagree. */
function parsePack(raw: unknown, id: string): WorkflowNodePack {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("INVALID_NODE_PACK: a node pack must be a JSON object");
  }
  const pack = WorkflowNodePackSchema.parse({ ...(raw as Record<string, unknown>), id });
  assertNodePackAtomicSkills(pack.node);
  return pack;
}

function toRecord(
  pack: WorkflowNodePack,
  scope: NodePackScope,
  sourcePath?: string,
): NodePackRecord {
  return {
    id: pack.id, title: pack.title,
    ...(pack.description === undefined ? {} : { description: pack.description }),
    scope, executionMode: pack.executionMode, node: pack.node,
    overriddenScopes: [],
    ...(sourcePath === undefined ? {} : { sourcePath }) };
}

function builtinTier(): readonly NodePackRecord[] {
  return [
    toRecord(parsePack(researchPack, "research"), "builtin", "builtin:research"),
    toRecord(parsePack(codeReviewPack, "code-review"), "builtin", "builtin:code-review"),
    toRecord(parsePack(parallelResearchPack, "parallel-research"), "builtin", "builtin:parallel-research"),
    toRecord(parsePack(potetoArchitectPack, "poteto-architect"), "builtin", "builtin:poteto-architect"),
    toRecord(parsePack(potetoSimplifyPack, "poteto-simplify"), "builtin", "builtin:poteto-simplify"),
  ];
}

function readDirectoryTier(directory: string, scope: NodePackScope): readonly NodePackRecord[] {
  if (!existsSync(directory)) return [];
  let names: string[];
  try { names = readdirSync(directory).sort(); } catch { return []; }
  const packs: NodePackRecord[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -".json".length);
    if (!STORE_ID_PATTERN.test(id)) continue;
    const sourcePath = path.join(directory, name);
    try {
      const raw = readFileSync(sourcePath, "utf8");
      if (raw.length > MAX_PACK_BYTES) continue;
      packs.push(toRecord(parsePack(JSON.parse(raw), id), scope, sourcePath));
    } catch {
      // A malformed pack is skipped, never half-loaded.
    }
  }
  return packs;
}

function packPath(dataDir: string, id: string, scope: WritablePresetScope, projectKey?: string): string {
  if (scope === "global") return path.join(dataDir, "node-packs", `${id}.json`);
  return path.join(dataDir, "projects", assertProjectKey(projectKey), "node-packs", `${id}.json`);
}

export function createNodePackStore(options: {
  readonly dataDir: string;
  readonly host: Pick<WorkflowHostPort, "readRepoPresets" | "writeRepoPreset" | "deleteRepoPreset">;
  readonly nowMs?: () => number;
}): NodePackStore {
  const { dataDir, host } = options;
  const nowMs = options.nowMs ?? Date.now;

  async function repoTier(repoPath: string | undefined): Promise<readonly NodePackRecord[]> {
    if (!repoPath) return [];
    let entries: Awaited<ReturnType<typeof host.readRepoPresets>>["presets"];
    try {
      entries = (await host.readRepoPresets({ repoPath, subdir: "node-packs" })).presets;
    } catch {
      return [];
    }
    const packs: NodePackRecord[] = [];
    for (const entry of entries) {
      try {
        if (entry.json.length > MAX_PACK_BYTES) continue;
        packs.push(toRecord(parsePack(JSON.parse(entry.json), entry.id), "project_repo", entry.path));
      } catch {
        // Skip malformed repository packs; a broken file never blocks others.
      }
    }
    return packs;
  }

  async function listResolvedNodePacks(projectKey?: string, repoPath?: string): Promise<readonly NodePackRecord[]> {
    const tiers: readonly { scope: NodePackScope; packs: readonly NodePackRecord[] }[] = [
      { scope: "builtin", packs: builtinTier() },
      { scope: "global", packs: readDirectoryTier(path.join(dataDir, "node-packs"), "global") },
      { scope: "project_external", packs: projectKey
        ? readDirectoryTier(path.join(dataDir, "projects", assertProjectKey(projectKey), "node-packs"), "project_external")
        : [] },
      { scope: "project_repo", packs: await repoTier(repoPath) } ];
    const byId = new Map<string, { pack: NodePackRecord; scopes: NodePackScope[] }>();
    for (const tier of tiers) {
      for (const pack of tier.packs) {
        const current = byId.get(pack.id);
        const scopes = current ? [...current.scopes] : [];
        if (!scopes.includes(tier.scope)) scopes.push(tier.scope);
        byId.set(pack.id, { pack, scopes });
      }
    }
    return [...byId.values()]
      .sort((left, right) => left.pack.id.localeCompare(right.pack.id))
      .map(({ pack, scopes }) => ({ ...pack, overriddenScopes: scopes.filter((scope) => scope !== pack.scope) }));
  }

  async function getNodePack(id: string, lookup: NodePackLookup = {}): Promise<NodePackRecord | null> {
    assertStoreId(id, STORE_ID_PATTERN, "INVALID_NODE_PACK_ID");
    if (lookup.scope === undefined) {
      return (await listResolvedNodePacks(lookup.projectKey, lookup.repoPath)).find((pack) => pack.id === id) ?? null;
    }
    if (lookup.scope === "builtin") return builtinTier().find((pack) => pack.id === id) ?? null;
    if (lookup.scope === "project_repo") {
      return (await repoTier(lookup.repoPath)).find((pack) => pack.id === id) ?? null;
    }
    const target = packPath(dataDir, id, lookup.scope, lookup.projectKey);
    if (!existsSync(target)) return null;
    try {
      return toRecord(parsePack(JSON.parse(readFileSync(target, "utf8")), id), lookup.scope, target);
    } catch {
      return null;
    }
  }

  async function saveNodePack(input: Parameters<NodePackStore["saveNodePack"]>[0]) {
    const id = assertStoreId(input.id, STORE_ID_PATTERN, "INVALID_NODE_PACK_ID");
    const scope = assertWritableScope(input.scope);
    // Re-parsed before it is serialized: an orchestrator skill never reaches disk.
    const pack = parsePack({
      schemaVersion: 1,
      title: input.title,
      ...(input.description === undefined ? {} : { description: input.description }),
      executionMode: input.executionMode,
      node: input.node,
    }, id);
    const json = `${JSON.stringify(pack, null, 2)}\n`;
    if (scope === "project_repo") {
      if (!input.repoPath) throw new Error("REPO_PATH_REQUIRED: project_repo node packs need a repository path");
      if ((await repoTier(input.repoPath)).some((entry) => entry.id === id) && input.overwrite !== true) {
        throw new Error(`NODE_PACK_EXISTS: node pack ${JSON.stringify(id)} already exists in project_repo`);
      }
      await host.writeRepoPreset({ repoPath: input.repoPath, id, json, subdir: "node-packs" });
      return { id, scope, savedAt: nowMs() };
    }
    const target = packPath(dataDir, id, scope, input.projectKey);
    if (existsSync(target) && input.overwrite !== true) {
      throw new Error(`NODE_PACK_EXISTS: node pack ${JSON.stringify(id)} already exists in ${scope}`);
    }
    writeJsonAtomic(target, json);
    return { id, scope, savedAt: nowMs() };
  }

  async function deleteNodePack(input: Parameters<NodePackStore["deleteNodePack"]>[0]) {
    const id = assertStoreId(input.id, STORE_ID_PATTERN, "INVALID_NODE_PACK_ID");
    const scope = assertWritableScope(input.scope);
    if (scope === "project_repo") {
      if (!input.repoPath) throw new Error("REPO_PATH_REQUIRED: project_repo node packs need a repository path");
      return host.deleteRepoPreset({ repoPath: input.repoPath, id, subdir: "node-packs" });
    }
    const target = packPath(dataDir, id, scope, input.projectKey);
    if (!existsSync(target)) return { deleted: false };
    unlinkSync(target);
    return { deleted: true };
  }

  return { listResolvedNodePacks, getNodePack, saveNodePack, deleteNodePack };
}
