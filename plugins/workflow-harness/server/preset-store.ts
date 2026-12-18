import { createHash } from "node:crypto";
import tddBugfixPreset from "../presets/tdd-bugfix.json" with { type: "json" };
import arenaInterrogatePreset from "../presets/arena-interrogate.json" with { type: "json" };
import openspecDeliveryPreset from "../presets/openspec-delivery.json" with { type: "json" };
import potetoEngineeringPreset from "../presets/poteto-engineering.json" with { type: "json" };
import researchRfcPreset from "../presets/research-rfc.json" with { type: "json" };
import { canonicalJsonStringify } from "../lib/canonical-json.ts";
import { compileWorkflowSpec, WorkflowSpecSchema, type WorkflowSpec } from "../lib/compile-spec.ts";
import type { PresetScope } from "../lib/domain-types.ts";
import type { WorkflowGraph } from "../lib/graph-ir.ts";
import type { WorkflowHostPort, WorkflowRunRecord } from "../kernel/ports.ts";
import { assertStoreId, STORE_ID_PATTERN } from "./store-paths.ts";
import { createTieredStore, type TieredScope } from "./tiered-store.ts";

/** Four-tier preset store: builtin < global < project_external < project_repo. */
export const PRESET_ID_PATTERN = STORE_ID_PATTERN;

export interface PresetRecord {
  readonly id: string; readonly title: string; readonly description?: string;
  readonly scope: TieredScope; readonly spec: WorkflowSpec; readonly graph: WorkflowGraph;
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

const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");
const builtinReadOnlyError = (id: string): Error =>
  new Error(`BUILTIN_PRESET_READ_ONLY: preset ${JSON.stringify(id)} is bundled read-only; fork it to global, project_external, or project_repo`);

function loadPreset(id: string, scope: TieredScope, raw: unknown, sourcePath?: string): PresetRecord {
  let candidate: unknown = raw;
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    if ("spec" in record && !("steps" in record) && !("graph" in record)) candidate = record["spec"];
  }
  const spec = WorkflowSpecSchema.parse(candidate);
  assertStoreId(id, PRESET_ID_PATTERN, "INVALID_PRESET_ID");
  const graph = compileWorkflowSpec(spec);
  return {
    id, title: spec.title, ...(spec.description === undefined ? {} : { description: spec.description }),
    scope, spec, graph, graphHash: sha256(canonicalJsonStringify(graph)),
    contentHash: sha256(canonicalJsonStringify(spec)), overriddenScopes: [],
    ...(sourcePath === undefined ? {} : { sourcePath }),
  };
}

function builtinTier(): readonly PresetRecord[] {
  return [
    loadPreset("tdd-bugfix", "builtin", tddBugfixPreset, "builtin:tdd-bugfix"),
    loadPreset("arena-interrogate", "builtin", arenaInterrogatePreset, "builtin:arena-interrogate"),
    loadPreset("openspec-delivery", "builtin", openspecDeliveryPreset, "builtin:openspec-delivery"),
    loadPreset("poteto-engineering", "builtin", potetoEngineeringPreset, "builtin:poteto-engineering"),
    loadPreset("research-rfc", "builtin", researchRfcPreset, "builtin:research-rfc"),
  ];
}

export function createPresetStore(options: {
  readonly dataDir: string;
  readonly host: Pick<WorkflowHostPort, "readRepoPresets" | "writeRepoPreset" | "deleteRepoPreset">;
  readonly nowMs?: () => number;
}): PresetStore {
  const store = createTieredStore<PresetRecord>({
    dataDir: options.dataDir, folder: "presets", host: options.host, nowMs: options.nowMs ?? Date.now,
    idErrorCode: "INVALID_PRESET_ID", readOnlyError: builtinReadOnlyError,
    existsErrorCode: "PRESET_EXISTS", entityLabel: "preset",
    builtins: builtinTier, load: loadPreset,
    withOverridden: (entry, overriddenScopes) => ({ ...entry, overriddenScopes }),
  });

  async function savePreset(input: Parameters<PresetStore["savePreset"]>[0]) {
    const id = store.assertId(input.id);
    if (input.scope === "builtin") throw builtinReadOnlyError(id);
    if (input.scope === "dynamic") throw new Error("INVALID_PRESET_SCOPE: dynamic presets live only inside a run snapshot");
    const description = input.description ?? input.spec.description;
    const spec = WorkflowSpecSchema.parse({
      schemaVersion: input.spec.schemaVersion, id, title: input.title,
      ...(description === undefined ? {} : { description }),
      ...(input.spec.steps === undefined ? {} : { steps: input.spec.steps }),
      ...(input.spec.graph === undefined ? {} : { graph: input.spec.graph }),
    });
    compileWorkflowSpec(spec);
    return store.write({
      id, scope: input.scope, json: `${JSON.stringify(spec, null, 2)}\n`,
      ...(input.overwrite === undefined ? {} : { overwrite: input.overwrite }),
      ...(input.projectKey === undefined ? {} : { projectKey: input.projectKey }),
      ...(input.repoPath === undefined ? {} : { repoPath: input.repoPath }),
    });
  }

  return {
    listResolvedPresets: store.list,
    getPreset: async (id, lookup = {}) => {
      if (lookup.scope === "dynamic") { store.assertId(id); return null; }
      return store.get(id, {
        ...(lookup.scope === undefined ? {} : { scope: lookup.scope }),
        ...(lookup.projectKey === undefined ? {} : { projectKey: lookup.projectKey }),
        ...(lookup.repoPath === undefined ? {} : { repoPath: lookup.repoPath }),
      });
    },
    savePreset,
    deletePreset: async (input) => {
      const id = store.assertId(input.id);
      if (input.scope === "builtin") throw builtinReadOnlyError(id);
      if (input.scope === "dynamic") return { deleted: false };
      return store.remove({
        id, scope: input.scope,
        ...(input.projectKey === undefined ? {} : { projectKey: input.projectKey }),
        ...(input.repoPath === undefined ? {} : { repoPath: input.repoPath }),
      });
    },
    promoteRunToPreset: (run, input) => savePreset({
      id: input.id, title: input.title, scope: input.scope, overwrite: true,
      spec: WorkflowSpecSchema.parse({
        schemaVersion: 1, id: input.id, title: input.title,
        ...(input.description === undefined ? {} : { description: input.description }),
        graph: run.graph,
      }),
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.projectKey === undefined ? {} : { projectKey: input.projectKey }),
      ...(input.repoPath === undefined ? {} : { repoPath: input.repoPath }),
    }),
  };
}
