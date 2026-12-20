import openspecDeliveryPlaybook from "../playbooks/openspec-delivery.json" with { type: "json" };
import potetoEngineeringPlaybook from "../playbooks/poteto-engineering.json" with { type: "json" };
import researchRfcPlaybook from "../playbooks/research-rfc.json" with { type: "json" };
import securityHardeningPlaybook from "../playbooks/security-hardening.json" with { type: "json" };
import tddBugfixPlaybook from "../playbooks/tdd-bugfix.json" with { type: "json" };
import type { TierScope, WritableScope } from "../lib/domain-types.ts";
import { PlaybookSpecSchema, type PlaybookSpec } from "../lib/playbook.ts";
import type { WorkflowHostRouter } from "./ports.ts";
import { createTieredStore, type TieredScope } from "./tiered-store.ts";

/** Four-tier Playbook store: builtin < global < project_external < project_repo. */

export interface PlaybookRecord {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly scope: TierScope;
  readonly spec: PlaybookSpec;
  readonly overriddenScopes: readonly TierScope[];
  readonly sourcePath?: string;
}

export interface PlaybookStore {
  list(projectKey?: string, repoPath?: string, hostId?: string): Promise<readonly PlaybookRecord[]>;
  get(id: string, lookup?: {
    readonly scope?: TierScope; readonly projectKey?: string;
    readonly repoPath?: string; readonly hostId?: string;
  }): Promise<PlaybookRecord | null>;
  save(input: {
    readonly id: string;
    readonly scope: WritableScope;
    readonly spec: PlaybookSpec;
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
  new Error(`BUILTIN_PLAYBOOK_READ_ONLY: playbook ${JSON.stringify(id)} is bundled read-only; copy it to global, project_external, or project_repo`);

function assertWritableScope(scope: string): WritableScope {
  if (scope === "global" || scope === "project_external" || scope === "project_repo") return scope;
  throw readOnlyError(scope);
}

function loadPlaybook(id: string, scope: TieredScope, raw: unknown, sourcePath?: string): PlaybookRecord {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("INVALID_PLAYBOOK: playbook document must be a JSON object");
  }
  const spec = PlaybookSpecSchema.parse({ ...(raw as Record<string, unknown>), id });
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

function builtinTier(): readonly PlaybookRecord[] {
  return [
    loadPlaybook("poteto-engineering", "builtin", potetoEngineeringPlaybook, "builtin:poteto-engineering"),
    loadPlaybook("tdd-bugfix", "builtin", tddBugfixPlaybook, "builtin:tdd-bugfix"),
    loadPlaybook("openspec-delivery", "builtin", openspecDeliveryPlaybook, "builtin:openspec-delivery"),
    loadPlaybook("research-rfc", "builtin", researchRfcPlaybook, "builtin:research-rfc"),
    loadPlaybook("security-hardening", "builtin", securityHardeningPlaybook, "builtin:security-hardening"),
  ];
}

export function createPlaybookStore(options: {
  readonly dataDir: string;
  readonly hosts: WorkflowHostRouter;
  readonly nowMs?: () => number;
}): PlaybookStore {
  const store = createTieredStore<PlaybookRecord>({
    dataDir: options.dataDir,
    folder: "playbooks",
    repoSubdir: "playbooks",
    hosts: options.hosts,
    nowMs: options.nowMs ?? Date.now,
    idErrorCode: "INVALID_PLAYBOOK_ID",
    readOnlyError,
    existsErrorCode: "PLAYBOOK_EXISTS",
    entityLabel: "playbook",
    builtins: builtinTier,
    load: loadPlaybook,
    withOverridden: (entry, overriddenScopes) => ({ ...entry, overriddenScopes }),
  });

  return {
    list: store.list,
    get: store.get,
    save: async (input) => {
      const id = store.assertId(input.id);
      const scope = assertWritableScope(input.scope);
      const spec = PlaybookSpecSchema.parse({ ...input.spec, id });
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
