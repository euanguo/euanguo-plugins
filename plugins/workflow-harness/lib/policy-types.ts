import type { NodeId } from "./ids.ts";

/** Shared result and violation shapes for each policy proof module. */

export interface PolicyViolation {
  readonly code: string;
  readonly message: string;
  readonly nodeIds?: readonly NodeId[];
}

export interface PolicyValidationResult {
  readonly ok: boolean;
  readonly violations: readonly PolicyViolation[];
}

export interface PolicyValidationOptions {
  /** When false, git-dependent workspace modes are statically refused. */
  readonly isGitRepo?: boolean;
  /** Require every `project_gates` tier to have configured commands. */
  readonly requireConfiguredObligations?: boolean;
}

export type Violations = PolicyViolation[];

export function recordViolation(
  violations: Violations,
  code: string,
  message: string,
  nodeIds?: readonly NodeId[],
): void {
  violations.push(nodeIds ? { code, message, nodeIds } : { code, message });
}
