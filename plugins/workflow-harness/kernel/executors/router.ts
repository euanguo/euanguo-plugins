import { evaluateCondition, type RouterNodeSpec } from "../../lib/graph-ir.ts";
import { conditionContext } from "../state.ts";
import {
  failure,
  pass,
  type ExecutorContext,
  type ExecutorOutcome,
} from "./types.ts";

/**
 * Bounded branch selection over the typed condition AST.
 *
 * The router is the only node that may fire a `loop_back` edge, and it counts
 * its own visits. Hitting `maxVisits` escalates to a human (or fails the run),
 * so an oscillating reviewer can never spin a graph forever — the type system
 * already made illegal cycles unrepresentable.
 */

export async function executeRouter(
  ctx: ExecutorContext,
): Promise<ExecutorOutcome> {
  const node = ctx.node as RouterNodeSpec;
  const visits = ctx.state.executions.filter(
    (record) => record.nodeId === node.id && record.status === "passed",
  ).length;

  if (visits >= node.maxVisits) {
    if (node.onMaxVisits === "fail_run") {
      return failure(`max_visits_exceeded: ${node.id} reached ${visits}`, {
        visits,
      });
    }
    return {
      status: "awaiting_human",
      output: { escalated: true, visits, router: node.id },
      gate: {
        gateKind: "approval",
        title: `${node.label}: visit limit reached`,
        body: `Router "${node.id}" reached its ${node.maxVisits}-visit limit. Decide whether to continue or stop.`,
        threadId: ctx.exec.threadId,
      },
    };
  }

  const context = conditionContext(ctx.state);
  const selected = node.routes.find((route) =>
    evaluateCondition(route.when, context),
  );
  const target = selected?.to ?? node.defaultTo;
  return pass(
    {
      route: target,
      label: selected?.label ?? "default",
      visit: ctx.visitIndex,
      loops: selected?.isLoopBack ?? false,
    },
    { routeTo: target },
  );
}
