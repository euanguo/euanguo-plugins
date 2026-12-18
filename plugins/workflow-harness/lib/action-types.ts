import type { z } from "zod";

/**
 * The contract every action entry and every derived RPC method shares.
 *
 * Kept in its own file so the preset/run and gate/artifact tables can both
 * satisfy it without importing each other.
 */

export type WorkflowActionAccess = "read" | "operator" | "ui_only_human";

export interface WorkflowActionDefinition {
  readonly input: z.ZodType;
  readonly output: z.ZodType;
  readonly access: WorkflowActionAccess;
  readonly cliPath: string;
  readonly summary: string;
}

export interface WorkflowRpcMethodContract {
  readonly input: z.ZodType;
  readonly output: z.ZodType;
  readonly experimental_description?: string;
}

export type WorkflowRpcContract = Readonly<
  Record<string, WorkflowRpcMethodContract>
>;

/** `run.approve_graph` -> `runApproveGraph`, the BB RPC method name. */
export function toRpcMethodName(actionName: string): string {
  const [group = "", verb = ""] = actionName.split(".");
  const camel = verb
    .split("_")
    .map((part, index) =>
      index === 0 ? part : `${part.charAt(0).toUpperCase()}${part.slice(1)}`,
    )
    .join("");
  return `${group}${camel.charAt(0).toUpperCase()}${camel.slice(1)}`;
}
