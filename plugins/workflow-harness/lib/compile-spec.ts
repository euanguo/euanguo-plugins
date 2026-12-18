import { compileWorkflowSpec } from "./compile-flow.ts";
import type { WorkflowGraph } from "./graph-ir.ts";
import { WorkflowSpecSchema, type WorkflowSpec } from "./flow-spec.ts";
import { SKELETON_SPEC_DATA, type SkeletonId } from "./skeleton-data.ts";

/**
 * Structured Flow -> normalized Graph IR.
 *
 * Authors write `steps`, `parallel`, bounded `loop`, and `branch` blocks; the
 * compiler emits every node, sequence edge, and loop-back edge. Hand-wiring a
 * cycle or forgetting a join edge becomes unrepresentable rather than a review
 * comment. The schema, compiler, and Mermaid exporter each live in their own
 * file to stay under the structural wall; this facade is the public surface.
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
export { exportGraphToMermaid } from "./mermaid.ts";
export { SKELETON_IDS, type SkeletonId } from "./skeleton-data.ts";

/** Pre-proved skeletons an AI synthesizer can patch instead of starting cold. */
export const SKELETON_SPECS: Readonly<Record<SkeletonId, WorkflowSpec>> = {
  tdd_fix: WorkflowSpecSchema.parse(SKELETON_SPEC_DATA.tdd_fix),
  arena_interrogate: WorkflowSpecSchema.parse(
    SKELETON_SPEC_DATA.arena_interrogate,
  ),
  parallel_research: WorkflowSpecSchema.parse(
    SKELETON_SPEC_DATA.parallel_research,
  ),
  openspec_delivery: WorkflowSpecSchema.parse(
    SKELETON_SPEC_DATA.openspec_delivery,
  ),
};

export function buildSkeletonGraph(skeletonId: SkeletonId): WorkflowGraph {
  return compileWorkflowSpec(SKELETON_SPECS[skeletonId]);
}
