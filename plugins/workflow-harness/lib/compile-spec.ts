/**
 * Structured Flow -> normalized Graph IR.
 *
 * Authors write `steps`, `parallel`, bounded `loop`, and `branch` blocks; the
 * compiler emits every node, sequence edge, and loop-back edge. The schema,
 * compiler, and policy proof each live in their own file to stay under the
 * structural wall; this facade is the public surface.
 */

export {
  WorkflowPresetSchema,
  WorkflowSpecCompileError,
  WorkflowSpecSchema,
  type BranchBlockSpec,
  type BranchCaseSpec,
  type FlowStepSpec,
  type LoopBlockSpec,
  type ParallelBlockSpec,
  type StepsBlockSpec,
  type WorkflowPreset,
  type WorkflowSpec,
  type WorkflowSpecInput,
} from "./flow-spec.ts";
export { compileWorkflowSpec } from "./compile-flow.ts";

export const SKELETON_IDS = [
  "tdd_fix",
  "arena_interrogate",
  "parallel_research",
  "openspec_delivery",
] as const;

export type SkeletonId = (typeof SKELETON_IDS)[number];

/** Builtin preset backing each legacy skeleton id; no duplicated graph data. */
export const SKELETON_PRESET_IDS: Readonly<Record<SkeletonId, string>> = {
  tdd_fix: "tdd-bugfix",
  arena_interrogate: "arena-interrogate",
  parallel_research: "research-rfc",
  openspec_delivery: "openspec-delivery",
};
