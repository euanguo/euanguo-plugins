import type { z } from "zod";

/** Single-source action descriptor shared by RPC, CLI, agent tools, and UI hooks. */

export type ActionAccess = "agent" | "ui_only_human";

export interface ActionSpec<
  I extends z.ZodType = z.ZodType,
  O extends z.ZodType = z.ZodType,
> {
  readonly input: I;
  readonly output: O;
  readonly access: ActionAccess;
  readonly retryable: boolean;
  readonly summary: string;
  readonly cliPath: string;
  readonly agentTool?: string;
  /** Maps the first positional CLI token to the target action field(s). */
  readonly cliPositional?: (token: string) => Readonly<Record<string, unknown>>;
}

export function defineAction<I extends z.ZodType, O extends z.ZodType>(
  spec: ActionSpec<I, O>,
): ActionSpec<I, O> {
  return spec;
}

export function toRpcMethodName(actionName: string): string {
  return `wh.${actionName}`;
}
