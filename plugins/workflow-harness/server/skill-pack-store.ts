import codeReviewPack from "../node-packs/code-review.json" with { type: "json" };
import parallelResearchPack from "../node-packs/parallel-research.json" with { type: "json" };
import potetoArchitectPack from "../node-packs/poteto-architect.json" with { type: "json" };
import potetoSimplifyPack from "../node-packs/poteto-simplify.json" with { type: "json" };
import researchPack from "../node-packs/research.json" with { type: "json" };
import type { TierScope, WritableScope } from "../lib/domain-types.ts";
import { assertAtomicSkills, SkillPackSpecSchema, type SkillPackSpec } from "../lib/skill-pack.ts";
import type { WorkflowHostRouter } from "./ports.ts";
import { createTieredStore, type TieredScope } from "./tiered-store.ts";

/** Four-tier Skill Pack store: builtin < global < project_external < project_repo. */

export interface SkillPackRecord {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly scope: TierScope;
  readonly spec: SkillPackSpec;
  readonly overriddenScopes: readonly TierScope[];
  readonly sourcePath?: string;
}

export interface SkillPackStore {
  list(projectKey?: string, repoPath?: string, hostId?: string): Promise<readonly SkillPackRecord[]>;
  get(id: string, lookup?: {
    readonly scope?: TierScope; readonly projectKey?: string;
    readonly repoPath?: string; readonly hostId?: string;
  }): Promise<SkillPackRecord | null>;
  save(input: {
    readonly id: string;
    readonly scope: WritableScope;
    readonly spec: SkillPackSpec;
    readonly overwrite?: boolean;
    readonly projectKey?: string;
    readonly repoPath?: string;
    readonly hostId?: string;
  }): Promise<{ readonly id: string; readonly scope: WritableScope; readonly savedAt: number }>;
  remove(input: {
    readonly id: string;
    readonly scope: WritableScope;
    readonly projectKey?: string;
    readonly repoPath?: string;
    readonly hostId?: string;
  }): Promise<{ readonly deleted: boolean }>;
}

const readOnlyError = (id: string) =>
  new Error(`BUILTIN_SKILL_PACK_READ_ONLY: skill pack ${JSON.stringify(id)} is bundled read-only; copy it to global, project_external, or project_repo`);

function assertWritableScope(scope: string): WritableScope {
  if (scope === "global" || scope === "project_external" || scope === "project_repo") return scope;
  throw readOnlyError(scope);
}

function loadPack(id: string, scope: TieredScope, raw: unknown, sourcePath?: string): SkillPackRecord {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("INVALID_SKILL_PACK: skill pack must be a JSON object");
  }
  const spec = SkillPackSpecSchema.parse({ ...(raw as Record<string, unknown>), id });
  assertAtomicSkills(spec.skills);
  return {
    id: spec.id,
    title: spec.title,
    ...(spec.description === undefined ? {} : { description: spec.description }),
    scope,
    spec,
    overriddenScopes: [],
    ...(sourcePath === undefined ? {} : { sourcePath }),
  };
}

function builtinTier(): readonly SkillPackRecord[] {
  return [
    loadPack("code-review", "builtin", codeReviewPack, "builtin:code-review"),
    loadPack("poteto-architect", "builtin", potetoArchitectPack, "builtin:poteto-architect"),
    loadPack("poteto-simplify", "builtin", potetoSimplifyPack, "builtin:poteto-simplify"),
    loadPack("research", "builtin", researchPack, "builtin:research"),
    loadPack("parallel-research", "builtin", parallelResearchPack, "builtin:parallel-research"),
  ];
}

export function createSkillPackStore(options: {
  readonly dataDir: string;
  readonly hosts: WorkflowHostRouter;
  readonly nowMs?: () => number;
}): SkillPackStore {
  const store = createTieredStore<SkillPackRecord>({
    dataDir: options.dataDir,
    folder: "node-packs",
    repoSubdir: "node-packs",
    hosts: options.hosts,
    nowMs: options.nowMs ?? Date.now,
    idErrorCode: "INVALID_SKILL_PACK_ID",
    readOnlyError,
    existsErrorCode: "SKILL_PACK_EXISTS",
    entityLabel: "skill pack",
    builtins: builtinTier,
    load: loadPack,
    withOverridden: (entry, overriddenScopes) => ({ ...entry, overriddenScopes }),
  });

  return {
    list: store.list,
    get: store.get,
    save: async (input) => {
      const id = store.assertId(input.id);
      const scope = assertWritableScope(input.scope);
      const spec = SkillPackSpecSchema.parse({ ...input.spec, id });
      assertAtomicSkills(spec.skills);
      return store.write({
        id,
        scope,
        json: `${JSON.stringify(spec, null, 2)}\n`,
        ...(input.overwrite === undefined ? {} : { overwrite: input.overwrite }),
        ...(input.projectKey === undefined ? {} : { projectKey: input.projectKey }),
        ...(input.repoPath === undefined ? {} : { repoPath: input.repoPath }),
        ...(input.hostId === undefined ? {} : { hostId: input.hostId }),
      });
    },
    remove: async (input) => store.remove({
      id: store.assertId(input.id),
      scope: assertWritableScope(input.scope),
      ...(input.projectKey === undefined ? {} : { projectKey: input.projectKey }),
      ...(input.repoPath === undefined ? {} : { repoPath: input.repoPath }),
      ...(input.hostId === undefined ? {} : { hostId: input.hostId }),
    }),
  };
}
