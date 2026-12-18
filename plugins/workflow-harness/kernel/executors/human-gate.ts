import { evaluateCondition, type HumanGateNodeSpec } from "../../lib/graph-ir.ts";
import { nodeOutputAt, conditionContext } from "../state.ts";
import {
  failure,
  pass,
  type ExecutorContext,
  type ExecutorOutcome,
} from "./types.ts";

/**
 * Real-human gates.
 *
 * A `ui_only` gate can only be resolved by a verified client caller, and a
 * thread-bound gate asks through BB's input request instead of pretending the
 * thread transcript is an approval. The engine stops the active-duration clock
 * while a gate waits, so a week-long human pause never burns the run budget.
 */

function renderPayload(
  ctx: ExecutorContext,
  node: HumanGateNodeSpec,
): string {
  const lines: string[] = [];
  for (const binding of node.payloadInputs) {
    const source = binding.source;
    if (source.kind === "node_output") {
      const output = nodeOutputAt(ctx.state, source.nodeId, source.visit ?? "latest");
      lines.push(`- ${binding.as} (from ${source.nodeId}): ${JSON.stringify(output ?? null).slice(0, 2000)}`);
      continue;
    }
    if (source.kind === "run_input") {
      lines.push(`- ${binding.as} (run input): ${JSON.stringify(ctx.state.run.runInput).slice(0, 2000)}`);
      continue;
    }
    lines.push(`- ${binding.as} (${source.kind})`);
  }
  return lines.length > 0 ? lines.join("\n") : "No payload bindings.";
}

export async function executeHumanGate(
  ctx: ExecutorContext,
): Promise<ExecutorOutcome> {
  const node = ctx.node as HumanGateNodeSpec;
  const policy = ctx.state.run.policy;

  // Static policy already refuses this; the runtime refuses it again because a
  // patched graph is still a graph.
  if (
    policy.uiOnlyGateKinds.includes(node.gateKind) &&
    node.policy !== "ui_only"
  ) {
    return failure("ui_only_gate_downgraded");
  }

  if (node.policy === "auto_if" && node.autoIf) {
    if (evaluateCondition(node.autoIf, conditionContext(ctx.state))) {
      return pass({ auto: true, gateKind: node.gateKind });
    }
  }

  const title = node.label;
  const body = `${node.gateKind}\n${renderPayload(ctx, node)}`;

  if (node.policy === "ui_only" && ctx.exec.threadId) {
    const response = await ctx.ports.threads.requestHumanInput({
      runId: ctx.state.run.id,
      nodeExecId: ctx.exec.id,
      threadId: ctx.exec.threadId,
      gateKind: node.gateKind,
      title,
      body,
      ...(node.formSchema ? { formSchema: node.formSchema } : {}),
    });
    if (response.answered) {
      return pass({ via: "thread_ui", answers: response.answers });
    }
  }

  return {
    status: "awaiting_human",
    output: { gateKind: node.gateKind, pending: true },
    gate: {
      gateKind: node.gateKind,
      title,
      body,
      threadId: ctx.exec.threadId,
    },
  };
}
