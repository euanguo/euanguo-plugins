import type { ReviewLens, RunStage } from "../lib/schemas.ts";
import { PLAN_STAGE_PLAYBOOK } from "./stage-playbooks/plan.ts";
import {
  REMEDIATION_STAGE_PLAYBOOK,
  SIMPLIFY_STAGE_PLAYBOOK,
} from "./stage-playbooks/remediation-and-simplify.ts";
import {
  REVIEW_STAGE_PLAYBOOK,
  SPEC_REVIEW_STAGE_PLAYBOOK,
  buildReviewStagePlaybook,
} from "./stage-playbooks/review.ts";
import {
  PREFLIGHT_STAGE_PLAYBOOK,
  WORKER_STAGE_PLAYBOOK,
} from "./stage-playbooks/worker.ts";

export type BuiltInPlaybookStage =
  | "spec_review"
  | "preflight"
  | "plan"
  | "waves"
  | "review"
  | "remediation"
  | "simplify";

export interface BuiltInStagePlaybook {
  readonly id: string;
  readonly stage: BuiltInPlaybookStage;
  readonly title: string;
  readonly content: string;
}

export const BUILT_IN_STAGE_PLAYBOOKS: Readonly<
  Record<BuiltInPlaybookStage, BuiltInStagePlaybook>
> = {
  spec_review: {
    id: "builtin:spec_review",
    stage: "spec_review",
    title: "Pre-Execution OpenSpec Audit",
    content: SPEC_REVIEW_STAGE_PLAYBOOK,
  },
  preflight: {
    id: "builtin:preflight",
    stage: "preflight",
    title: "Grounded Read-Only Preflight",
    content: PREFLIGHT_STAGE_PLAYBOOK,
  },
  plan: {
    id: "builtin:plan",
    stage: "plan",
    title: "Wave DAG Planning & Parallel Decomposition",
    content: PLAN_STAGE_PLAYBOOK,
  },
  waves: {
    id: "builtin:worker",
    stage: "waves",
    title: "Scoped Wave Implementation & Behavior-First TDD",
    content: WORKER_STAGE_PLAYBOOK,
  },
  review: {
    id: "builtin:review",
    stage: "review",
    title: "Adversarial Independent Blind Review",
    content: REVIEW_STAGE_PLAYBOOK,
  },
  remediation: {
    id: "builtin:remediation",
    stage: "remediation",
    title: "Root-Cause Remediation & 2-Strike Premise Discipline",
    content: REMEDIATION_STAGE_PLAYBOOK,
  },
  simplify: {
    id: "builtin:simplify",
    stage: "simplify",
    title: "Behavior-Preserving Simplification & Hygiene",
    content: SIMPLIFY_STAGE_PLAYBOOK,
  },
};

export { buildReviewStagePlaybook };

export interface BuiltInStagePlaybookOptions {
  readonly reviewLens?: ReviewLens;
}

export function getBuiltInStagePlaybook(
  stage: RunStage,
  enabled = true,
  options?: BuiltInStagePlaybookOptions,
): BuiltInStagePlaybook | null {
  if (!enabled) return null;
  if (stage === "review" && options?.reviewLens && options.reviewLens !== "general") {
    return {
      ...BUILT_IN_STAGE_PLAYBOOKS.review,
      content: buildReviewStagePlaybook(options.reviewLens),
    };
  }
  if (stage in BUILT_IN_STAGE_PLAYBOOKS) {
    return BUILT_IN_STAGE_PLAYBOOKS[stage as BuiltInPlaybookStage];
  }
  return null;
}
