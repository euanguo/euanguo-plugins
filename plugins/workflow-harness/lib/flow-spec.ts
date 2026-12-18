import { z } from "zod";
import { ConditionSchema, type Condition } from "./condition.ts";
import { PresetScopeSchema } from "./domain-types.ts";
import {
  AgentNodeSpecSchema, FanoutNodeSpecSchema, GRAPH_SCHEMA_VERSION, HostExecNodeSpecSchema,
  HumanGateNodeSpecSchema, WorkflowGraphSchema, type StructuredLeafNodeSpec,
} from "./graph-ir.ts";
import { NodeIdSchema, type NodeId } from "./ids.ts";

/**
 * The structured authoring surface: `steps`, `parallel`, bounded `loop`, and
 * `branch`, or a raw graph. `compile-spec.ts` turns this into the graph IR.
 */

export interface StepsBlockSpec {
  readonly kind: "steps";
  readonly label?: string | undefined;
  readonly steps: readonly FlowStepSpec[];
}

export interface ParallelBlockSpec {
  readonly kind: "parallel";
  readonly label?: string | undefined;
  readonly branches: readonly (readonly FlowStepSpec[])[];
}

export interface BranchCaseSpec {
  readonly when: Condition;
  readonly label?: string | undefined;
  readonly thenSteps: readonly FlowStepSpec[];
}

export interface BranchBlockSpec {
  readonly kind: "branch"; readonly id: NodeId; readonly label?: string | undefined;
  readonly description?: string | undefined; readonly cases: readonly BranchCaseSpec[];
  readonly fallback: readonly FlowStepSpec[];
}

export interface LoopBlockSpec {
  readonly kind: "loop"; readonly id: NodeId; readonly label?: string | undefined;
  readonly description?: string | undefined; readonly maxVisits: number;
  readonly onMaxVisits: "escalate_human_gate" | "fail_run"; readonly until: Condition;
  readonly preCheck?: boolean | undefined; readonly checkBefore?: boolean | undefined;
  readonly precheck?: boolean | undefined; readonly body: readonly FlowStepSpec[];
}

export type FlowStepSpec =
  | StructuredLeafNodeSpec
  | StepsBlockSpec
  | ParallelBlockSpec
  | BranchBlockSpec
  | LoopBlockSpec;

const LeafStepSchema = z.discriminatedUnion("kind", [
  AgentNodeSpecSchema,
  FanoutNodeSpecSchema,
  HostExecNodeSpecSchema,
  HumanGateNodeSpecSchema]);

const nestedFlow = z.lazy(() => FlowStepSchema);

const StepsBlockSchema = z.strictObject({
  kind: z.literal("steps"),
  label: z.string().trim().min(1).max(160).optional(),
  steps: z.array(nestedFlow).min(1).max(128),
});

const ParallelBlockSchema = z.strictObject({
  kind: z.literal("parallel"),
  label: z.string().trim().min(1).max(160).optional(),
  branches: z.array(z.array(nestedFlow).min(1).max(128)).min(2).max(16),
});

const BranchCaseSchema = z.strictObject({
  when: ConditionSchema,
  label: z.string().trim().min(1).max(120).optional(),
  thenSteps: z.array(nestedFlow).min(1).max(128),
});

const BranchBlockSchema = z.strictObject({
  kind: z.literal("branch"), id: NodeIdSchema, label: z.string().trim().min(1).max(160).optional(),
  description: z.string().trim().max(500).optional(),
  cases: z.array(BranchCaseSchema).min(1).max(16), fallback: z.array(nestedFlow).min(1).max(128),
});

const LoopBlockSchema = z.strictObject({
  kind: z.literal("loop"), id: NodeIdSchema, label: z.string().trim().min(1).max(160).optional(),
  description: z.string().trim().max(500).optional(), maxVisits: z.number().int().min(1).max(1000),
  onMaxVisits: z.enum(["escalate_human_gate", "fail_run"]), until: ConditionSchema,
  preCheck: z.boolean().optional(), checkBefore: z.boolean().optional(), precheck: z.boolean().optional(),
  body: z.array(nestedFlow).min(1).max(128),
});

const FlowStepSchema: z.ZodType<FlowStepSpec> = z.lazy(() =>
  z.union([
    LeafStepSchema,
    StepsBlockSchema,
    ParallelBlockSchema,
    BranchBlockSchema,
    LoopBlockSchema]),
);

const WorkflowSpecObjectSchema = z.strictObject({
  schemaVersion: z.literal(GRAPH_SCHEMA_VERSION),
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,79}$/u, "workflow id"),
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(2000).optional(),
  /** Exactly one authoring surface: structured blocks or a raw graph. */
  steps: z.array(FlowStepSchema).min(1).max(128).optional(),
  graph: WorkflowGraphSchema.optional(),
});

function refineAuthoringSurface(
  spec: { readonly steps?: readonly unknown[] | undefined; readonly graph?: unknown },
  context: z.RefinementCtx,
): void {
  const hasSteps = spec.steps !== undefined;
  const hasGraph = spec.graph !== undefined;
  if (hasSteps === hasGraph) {
    context.addIssue({
      code: "custom",
      path: hasSteps ? ["graph"] : ["steps"],
      message: "a workflow spec declares exactly one of steps or graph",
    });
  }
}

export const WorkflowSpecSchema =
  WorkflowSpecObjectSchema.superRefine(refineAuthoringSurface);

export type WorkflowSpec = z.infer<typeof WorkflowSpecSchema>;
export type WorkflowSpecInput = z.input<typeof WorkflowSpecSchema>;

/** A preset is a spec plus the physical scope it was loaded from. */
export const WorkflowPresetSchema = WorkflowSpecObjectSchema.extend({
  scope: PresetScopeSchema,
  sourcePath: z.string().trim().min(1).max(4096).optional() }).superRefine(refineAuthoringSurface);

export type WorkflowPreset = z.infer<typeof WorkflowPresetSchema>;

export class WorkflowSpecCompileError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`workflow spec cannot compile: ${issues.join("; ")}`);
    this.name = "WorkflowSpecCompileError";
    this.issues = issues;
  }
}
