import { z } from "zod";
import {
  FindingSeveritySchema,
  GitRefSchema,
  ReviewFindingStatusSchema,
  SessionIdSchema,
  SkillAuditFindingSchema,
} from "../belay-core/domain/index.ts";
import {
  BelayCatalogOutputSchema,
  BelayPolicyBundleSchema,
  BelaySessionDetailSchema,
  BelaySessionListItemSchema,
} from "./bb-domain.ts";
import { BelayRecipeSchema, SeatProfileSchema } from "./bb-policy.ts";
import {
  detectProjectGatesOutputSchema,
  listedSkillSummarySchema,
} from "./host-schemas.ts";
import {
  BELAY_MUTATION_ACTIONS,
  BelayTargetFields,
  defineBelayAction,
  type BelayActionAccess,
  type BelayActionSpec,
} from "./rpc-schemas-ops.ts";

export type { BelayActionAccess, BelayActionSpec };

export const UI_ONLY_HIGH_AUTHORITY_ACTIONS = [
  "profile.upsert",
  "review.waive",
  "debt.waive",
  "session.approve_signoff",
  "session.signoff",
  "loop.reset_breaker",
  "policy.update",
  "decision.supersede",
] as const;
export type UiOnlyHighAuthorityAction = (typeof UI_ONLY_HIGH_AUTHORITY_ACTIONS)[number];

const BELAY_READ_ACTIONS = {
  "session.list": defineBelayAction({
    input: z.strictObject({
      repoPath: z.string().trim().min(1).max(4096).optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    output: z.strictObject({
      sessions: z.array(BelaySessionListItemSchema).max(200),
      total: z.number().int().nonnegative(),
    }),
    access: "standard",
    retryable: true,
    summary: "List Belay verification sessions",
  }),
  "attention.summary": defineBelayAction({
    input: z.strictObject({
      limit: z.number().int().min(1).max(50).optional(),
    }),
    output: z.strictObject({
      count: z.number().int().nonnegative(),
      tone: z.enum(["critical", "warning"]).nullable(),
    }),
    access: "standard",
    retryable: true,
    summary: "Aggregate sidebar attention badge count and tone in one server-side read",
  }),
  "session.status": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      repoPath: z.string().trim().min(1).max(4096).optional(),
      /** Force the host Anti-Goodhart evaluation even without a custom window. */
      includeAntiGoodhart: z.boolean().optional(),
      /** Anti-Goodhart `audit` window: forwarded to the host evaluator, never widens policy. */
      baseRef: GitRefSchema.optional(),
      scopeGlobs: z.array(z.string().trim().min(1).max(512)).min(1).max(64).optional(),
      strictLangs: z.boolean().optional(),
    }),
    output: BelaySessionDetailSchema,
    access: "standard",
    retryable: true,
    summary: "Fetch full Belay session detail, audit, gates, reviews, debts, and breaker state",
  }),
  "catalog.list": defineBelayAction({
    input: z.strictObject({
      projectId: z.string().trim().min(1).max(160).optional(),
      threadId: z.string().trim().min(1).max(160).optional(),
      hostId: z.string().trim().min(1).max(160).optional(),
      sections: z.array(z.enum(["projects", "providers", "skills"])).max(3).optional(),
      query: z.string().trim().max(120).optional(),
      compact: z.boolean().optional(),
    }),
    output: BelayCatalogOutputSchema,
    access: "standard",
    retryable: true,
    summary: "Read live BB projects, providers/models, and skills catalog",
  }),
  "skills.list": defineBelayAction({
    input: z.strictObject({
      includeGlobal: z.boolean().optional(),
      ...BelayTargetFields,
    }),
    output: z.strictObject({ skills: z.array(listedSkillSummarySchema).max(1000) }),
    access: "standard",
    retryable: true,
    summary: "Discover agentskills.io L1-L3 skill bundles on the target host",
  }),
  "skills.audit": defineBelayAction({
    input: z.strictObject({
      dirPath: z.string().trim().min(1).max(4096),
      ...BelayTargetFields,
    }),
    output: z.strictObject({ findings: z.array(SkillAuditFindingSchema).max(1000) }),
    access: "standard",
    retryable: true,
    summary: "Audit a skill directory on the target host for supply-chain and safety rules",
  }),
  "recipes.list": defineBelayAction({
    input: z.strictObject({}),
    output: z.strictObject({ recipes: z.array(BelayRecipeSchema).max(64) }),
    access: "standard",
    retryable: true,
    summary: "List built-in Belay verification recipes",
  }),
  "recipes.get": defineBelayAction({
    input: z.strictObject({ id: z.string().trim().min(1).max(64) }),
    output: z.strictObject({ recipe: BelayRecipeSchema }),
    access: "standard",
    retryable: true,
    summary: "Fetch one built-in Belay verification recipe by id",
  }),
  "policy.get": defineBelayAction({
    input: z.strictObject({ projectId: z.string().trim().min(1).max(160).optional() }),
    output: BelayPolicyBundleSchema,
    access: "standard",
    retryable: true,
    summary: "Read global, project, and monotonically merged effective Belay policy",
  }),
  "profile.list": defineBelayAction({
    input: z.strictObject({}),
    output: z.strictObject({ profiles: z.array(SeatProfileSchema).max(64) }),
    access: "standard",
    retryable: true,
    summary: "List configured blind-review seat profiles",
  }),
  "gate.detect": defineBelayAction({
    input: z.strictObject({ ...BelayTargetFields }),
    output: detectProjectGatesOutputSchema,
    access: "standard",
    retryable: true,
    summary: "Detect suggested gate commands from repository metadata on the host",
  }),
} as const;

export const BELAY_ACTIONS = {
  ...BELAY_READ_ACTIONS,
  ...BELAY_MUTATION_ACTIONS,
} as const;

export type BelayActionName = keyof typeof BELAY_ACTIONS;
export const BELAY_ACTION_NAMES = Object.keys(BELAY_ACTIONS) as readonly BelayActionName[];

export function toBelayRpcMethodName<K extends BelayActionName>(action: K): `belay.${K}` {
  return `belay.${action}`;
}

export const belayRpcContract = Object.fromEntries(
  BELAY_ACTION_NAMES.map((name) => [
    toBelayRpcMethodName(name),
    {
      input: BELAY_ACTIONS[name].input,
      output: BELAY_ACTIONS[name].output,
      experimental_retryable: BELAY_ACTIONS[name].retryable,
      experimental_description: BELAY_ACTIONS[name].summary,
    },
  ]),
) as {
  readonly [K in BelayActionName as `belay.${K}`]: {
    readonly input: (typeof BELAY_ACTIONS)[K]["input"];
    readonly output: (typeof BELAY_ACTIONS)[K]["output"];
    readonly experimental_retryable: (typeof BELAY_ACTIONS)[K]["retryable"];
    readonly experimental_description: (typeof BELAY_ACTIONS)[K]["summary"];
  };
};

export { GitRefSchema, ReviewFindingStatusSchema, FindingSeveritySchema };
