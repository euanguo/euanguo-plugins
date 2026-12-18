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
import { createTieredStore, type TieredScope } from "./tiered-store.ts";

/** Four-tier single-node skill packs: builtin < global < project_external < project_repo. */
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

const readOnlyError = () =>
  new Error("BUILTIN_NODE_PACK_READ_ONLY: builtin packs are bundled read-only; fork to global, project_external, or project_repo");

function assertWritableScope(scope: string): WritablePresetScope {
  if (scope === "global" || scope === "project_external" || scope === "project_repo") return scope;
  if (scope === "builtin") throw readOnlyError();
  throw new Error(`INVALID_NODE_PACK_SCOPE: ${JSON.stringify(scope)} is not writable`);
}

function parsePack(raw: unknown, id: string): WorkflowNodePack {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("INVALID_NODE_PACK: a node pack must be a JSON object");
  }
  const pack = WorkflowNodePackSchema.parse({ ...(raw as Record<string, unknown>), id });
  assertNodePackAtomicSkills(pack.node);
  return pack;
}

function loadPack(id: string, scope: TieredScope, raw: unknown, sourcePath?: string): NodePackRecord {
  const pack = parsePack(raw, id);
  return {
    id: pack.id, title: pack.title, ...(pack.description === undefined ? {} : { description: pack.description }),
    scope, executionMode: pack.executionMode, node: pack.node, overriddenScopes: [],
    ...(sourcePath === undefined ? {} : { sourcePath }),
  };
}

function builtinTier(): readonly NodePackRecord[] {
  return [
    loadPack("research", "builtin", researchPack, "builtin:research"),
    loadPack("code-review", "builtin", codeReviewPack, "builtin:code-review"),
    loadPack("parallel-research", "builtin", parallelResearchPack, "builtin:parallel-research"),
    loadPack("poteto-architect", "builtin", potetoArchitectPack, "builtin:poteto-architect"),
    loadPack("poteto-simplify", "builtin", potetoSimplifyPack, "builtin:poteto-simplify"),
  ];
}

export function createNodePackStore(options: {
  readonly dataDir: string;
  readonly host: Pick<WorkflowHostPort, "readRepoPresets" | "writeRepoPreset" | "deleteRepoPreset">;
  readonly nowMs?: () => number;
}): NodePackStore {
  const store = createTieredStore<NodePackRecord>({
    dataDir: options.dataDir, folder: "node-packs", repoSubdir: "node-packs",
    host: options.host, nowMs: options.nowMs ?? Date.now,
    idErrorCode: "INVALID_NODE_PACK_ID", readOnlyError,
    existsErrorCode: "NODE_PACK_EXISTS", entityLabel: "node pack",
    builtins: builtinTier, load: loadPack,
    withOverridden: (entry, overriddenScopes) => ({ ...entry, overriddenScopes }),
  });

  return {
    listResolvedNodePacks: store.list,
    getNodePack: store.get,
    saveNodePack: async (input) => {
      const id = store.assertId(input.id);
      const scope = assertWritableScope(input.scope);
      const pack = parsePack({
        schemaVersion: 1, title: input.title,
        ...(input.description === undefined ? {} : { description: input.description }),
        executionMode: input.executionMode, node: input.node,
      }, id);
      return store.write({
        id, scope, json: `${JSON.stringify(pack, null, 2)}\n`,
        ...(input.overwrite === undefined ? {} : { overwrite: input.overwrite }),
        ...(input.projectKey === undefined ? {} : { projectKey: input.projectKey }),
        ...(input.repoPath === undefined ? {} : { repoPath: input.repoPath }),
      });
    },
    deleteNodePack: async (input) => store.remove({
      id: store.assertId(input.id), scope: assertWritableScope(input.scope),
      ...(input.projectKey === undefined ? {} : { projectKey: input.projectKey }),
      ...(input.repoPath === undefined ? {} : { repoPath: input.repoPath }),
    }),
  };
}
