import type { HumanGateKind } from "../../lib/domain-types.ts";
import type { WorkflowNodeSpec } from "../../lib/graph-ir.ts";
import type {
  KernelPorts,
  WorkflowArtifactRecord,
  WorkflowNodeExecutionRecord,
} from "../ports.ts";
import type { GraphPatch } from "../reducers/wave-plan-compiler.ts";
import type { RunState } from "../state.ts";

/**
 * The contract every executor shares.
 *
 * Executors own their side effects (host calls, threads, worktree rows) and
 * return a small outcome; the engine owns run status, fences, artifacts, graph
 * patches, and token activation. Splitting it that way keeps each executor a
 * deep module and keeps the transition rules in exactly one place.
 */

export type OutcomeStatus =
  | "passed"
  | "failed"
  | "skipped"
  | "awaiting_human"
  /** Work is in flight; a later submission or thread settle resolves it. */
  | "deferred";

export interface PendingGateInfo {
  readonly gateKind: HumanGateKind;
  readonly title: string;
  readonly body: string;
  readonly threadId: string | null;
}

export interface ExecutorOutcome {
  readonly status: OutcomeStatus;
  readonly output?: unknown;
  readonly error?: string;
  /** Router selection; also the only way a loop-back edge fires. */
  readonly routeTo?: string | null;
  readonly gate?: PendingGateInfo;
  readonly artifacts?: readonly WorkflowArtifactRecord[];
  readonly patch?: GraphPatch;
  readonly spendUsd?: number;
  readonly checkpointSha?: string;
  readonly executedCount?: number;
}

export interface ExecutorContext {
  readonly ports: KernelPorts;
  readonly state: RunState;
  readonly node: WorkflowNodeSpec;
  readonly exec: WorkflowNodeExecutionRecord;
  readonly visitIndex: number;
  readonly fence: number;
  readonly checkoutLockToken: string;
  readonly emit: (
    eventKey: string,
    eventType: string,
    payload?: unknown,
  ) => Promise<void>;
}

export function failure(error: string, output?: unknown): ExecutorOutcome {
  return output === undefined
    ? { status: "failed", error }
    : { status: "failed", error, output };
}

export function pass(output: unknown, extra: Partial<ExecutorOutcome> = {}): ExecutorOutcome {
  return { status: "passed", output, ...extra };
}

/** Strip one Markdown ```json fence so agent output parses deterministically. */
export function stripJsonFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(trimmed);
  if (fenced?.[1] !== undefined) return fenced[1].trim();
  const embedded = /```(?:json)?\s*([\s\S]*?)\s*```/iu.exec(trimmed);
  return embedded?.[1] !== undefined ? embedded[1].trim() : trimmed;
}

/** Agents print JSON (sometimes fenced); anything unparsable stays a string. */
export function parseJsonOutput(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  const candidate = stripJsonFence(raw);
  if (!candidate.startsWith("{") && !candidate.startsWith("[")) return raw;
  try {
    return JSON.parse(candidate);
  } catch {
    return raw;
  }
}


export function artifactFor(input: {
  readonly runId: string;
  readonly nodeExecId: string | null;
  readonly kind: string;
  readonly artifactKey: string;
  readonly status: WorkflowArtifactRecord["status"];
  readonly payload: unknown;
  readonly nowMs: number;
}): WorkflowArtifactRecord {
  return {
    id: `${input.runId}:${input.kind}:${input.artifactKey}`,
    runId: input.runId,
    nodeExecId: input.nodeExecId,
    kind: input.kind,
    artifactKey: input.artifactKey,
    status: input.status,
    payload: input.payload,
    createdAt: input.nowMs,
    updatedAt: input.nowMs,
  };
}
