import { z } from "zod";
import type { BbPluginApi, PluginAgentToolResult } from "@get-bb/plugin-sdk";
import { WORKFLOW_ACTIONS, type WorkflowActionName } from "../lib/contracts.ts";
import type { WorkflowNodeExecutionRecord } from "../kernel/ports.ts";
import { canOpenDispute, parseFindingState } from "../kernel/reducers/finding-reducer.ts";
import {
  agentToolCallerContext, executeAction, registerWorkflowRpc, toNodeSummary, toRunSummary,
  WorkflowActionError, type ActionCallerContext, type WorkflowActionRuntime,
} from "./action-router.ts";

/**
 * Agent tools and the one action executor the entry point wires.
 *
 * Tools are the chat-side surface; they never bypass access control. A
 * `ui_only_human` action is refused here so a human decision can only come from
 * the verified client, and every tool error is a structured code + message.
 */

const TOOL_TEXT_LIMIT = 12_000;
function boundToolText(value: unknown): string {
  let text: string;
  try { text = typeof value === "string" ? value : JSON.stringify(value); } catch { text = String(value); }
  return text.length <= TOOL_TEXT_LIMIT ? text : `${text.slice(0, TOOL_TEXT_LIMIT - 24)}\n… [truncated]`;
}
function toolOk(value: unknown): PluginAgentToolResult { return { content: [{ type: "text", text: boundToolText(value) }] }; }
function toolError(code: string, message?: string): PluginAgentToolResult {
  return { content: [{ type: "text", text: boundToolText({ ok: false, code, message: message ?? code }) }], isError: true };
}
function toolErrorFrom(error: unknown): PluginAgentToolResult {
  if (error instanceof WorkflowActionError) return toolError(error.code, error.message);
  return toolError("TOOL_ERROR", error instanceof Error ? error.message : String(error));
}

export function registerWorkflowTools(
  bb: BbPluginApi,
  runtime: WorkflowActionRuntime,
  execute: (actionName: string, input: unknown, caller: ActionCallerContext) => Promise<unknown>,
): void {
  bb.agents.registerTool({
    name: "wh_call",
    description: "Universal Workflow Harness operator tool for read/operator actions (presets, runs, artifacts, policies, profiles). ui_only_human decisions are refused; use the BB UI for waivers and sign-off.",
    parameters: z.object({ action: z.string().min(1), params: z.record(z.string(), z.unknown()).optional() }),
    async execute(params, ctx) {
      try {
        const action = WORKFLOW_ACTIONS[params.action as WorkflowActionName];
        if (!action) return toolError("UNKNOWN_ACTION", params.action);
        if (action.access === "ui_only_human") return toolError("UI_ONLY_REQUIRES_CLIENT", `${params.action} must be decided in the BB UI`);
        // The catalog payload is the one read that overflows a tool result, so
        // the agent surface asks for the compact form unless it opted out.
        const input = params.action === "catalog.list" && params.params?.["compact"] === undefined
          ? { ...(params.params ?? {}), compact: true }
          : params.params ?? {};
        return toolOk(await execute(params.action, input, agentToolCallerContext(ctx)));
      } catch (error) { return toolErrorFrom(error); }
    } });
  bb.agents.registerTool({
    name: "wh_status",
    experimental_alwaysListed: true,
    description: "Inspect the Workflow Harness run bound to this thread (or a named runId).",
    parameters: z.object({ runId: z.string().min(1).optional() }),
    async execute(params, ctx) {
      try {
        const run = params.runId ? await runtime.getRunOrThrow(params.runId) : runtime.findRunByThread(ctx.threadId);
        if (!run) return toolOk({ ok: false, code: "NO_BOUND_RUN" });
        const executions = await runtime.store.listNodeExecutions(run.id);
        return toolOk({ ok: true, run: toRunSummary(run), nodes: executions.slice(-64).map(toNodeSummary) });
      } catch (error) { return toolErrorFrom(error); }
    } });
  bb.agents.registerTool({
    name: "wh_submit_node",
    description: "Submit the output for your bound node execution. Requires the exact nodeExecId, visitIndex, attempt, and fence from your prompt.",
    parameters: z.object({ nodeExecId: z.string().min(1), visitIndex: z.number().int().nonnegative(), attempt: z.number().int().nonnegative(), fence: z.number().int().nonnegative(), output: z.unknown() }),
    async execute(params, ctx) {
      try {
        let record: WorkflowNodeExecutionRecord | null = null;
        for (const run of runtime.store.listRunsSync()) {
        const found = runtime.store.listNodeExecutionsSync(run.id).find((entry) => entry.id === params.nodeExecId);
          if (found) { record = found; break; }
        }
        if (!record) return toolError("UNKNOWN_EXECUTION", params.nodeExecId);
        if (record.threadId !== ctx.threadId) return toolError("THREAD_MISMATCH", "this execution belongs to another thread");
        const result = await runtime.engine.submitNodeOutput({ runId: record.runId, nodeExecId: record.id, visitIndex: params.visitIndex, attempt: params.attempt, fence: params.fence, output: params.output });
        // A settled execution (passed or failed) must drive the engine: a
        // rejected submission that failed the node would otherwise leave the
        // run stuck in `running` forever (#P0-2).
        if (result.accepted || result.status === "failed") await runtime.driveRun(record.runId);
        runtime.notify(record.runId);
        return toolOk(result);
      } catch (error) { return toolErrorFrom(error); }
    } });
  bb.agents.registerTool({
    name: "wh_request_gate",
    description: "Request a human gate decision (clarification, dispute, or approval) for a run. Disputes open at most once per finding artifact.",
    parameters: z.object({ runId: z.string().min(1).optional(), nodeId: z.string().min(1), visitIndex: z.number().int().nonnegative().optional(), gateKind: z.enum(["clarification", "dispute", "approval"]), payload: z.record(z.string(), z.unknown()).optional() }),
    async execute(params, ctx) {
      try {
        const run = params.runId ? await runtime.getRunOrThrow(params.runId) : runtime.findRunByThread(ctx.threadId);
        if (!run) return toolError("RUN_NOT_FOUND", params.runId ?? ctx.threadId);
        const ownsActiveExecution = runtime.store.listNodeExecutionsSync(run.id).some((record) =>
        record.threadId === ctx.threadId && (record.status === "running" || record.status === "awaiting_human"));
        if (!ownsActiveExecution) return toolError("THREAD_RUN_MISMATCH", "this thread does not own an active execution of the target run");
        const now = runtime.ports.clock.nowMs();
        const payload = params.payload ?? {};
        if (params.gateKind === "dispute") {
        const targetArtifactId = typeof payload["targetArtifactId"] === "string" ? payload["targetArtifactId"] : null;
        if (!targetArtifactId) return toolError("DISPUTE_TARGET_REQUIRED");
        const artifact = (await runtime.store.listArtifacts(run.id)).find((entry) => entry.id === targetArtifactId && entry.kind === "finding");
        if (!artifact) return toolError("UNKNOWN_FINDING", targetArtifactId);
        const finding = parseFindingState(artifact.payload);
        if (!finding || !canOpenDispute(finding)) return toolError("DISPUTE_LIMIT");
        await runtime.store.putArtifact({ ...artifact, status: "open", updatedAt: now, payload: { ...finding, disputeCount: finding.disputeCount + 1, status: "open", updatedAt: now } });
        await runtime.store.appendEvent({ runId: run.id, nodeExecId: artifact.nodeExecId, eventKey: `dispute:${artifact.id}:${finding.disputeCount + 1}`, eventType: "gate_requested", actor: `thread:${ctx.threadId}`, payload: { gateKind: "dispute", nodeId: params.nodeId, targetArtifactId }, createdAt: now });
        runtime.notify(run.id);
        return toolOk({ recorded: true, runId: run.id, gateKind: "dispute", artifactId: artifact.id });
        }
        const artifactId = `${run.id}:gate_request:${params.gateKind}:${params.nodeId}:${now}`;
        await runtime.store.putArtifact({
          id: artifactId, runId: run.id, nodeExecId: null, kind: "gate_request",
          artifactKey: `request:${params.nodeId}:${params.gateKind}:${now}`, status: "open",
          payload: { gateKind: params.gateKind, nodeId: params.nodeId, ...(params.visitIndex === undefined ? {} : { visitIndex: params.visitIndex }), payload, requestedByThreadId: ctx.threadId, requestedAt: now },
        createdAt: now, updatedAt: now,
      });
        await runtime.store.appendEvent({ runId: run.id, nodeExecId: null, eventKey: `gate_request:${params.gateKind}:${params.nodeId}:${now}`, eventType: "gate_requested", actor: `thread:${ctx.threadId}`, payload: { gateKind: params.gateKind, nodeId: params.nodeId }, createdAt: now });
        runtime.notify(run.id);
        return toolOk({ recorded: true, runId: run.id, gateKind: params.gateKind, artifactId });
      } catch (error) { return toolErrorFrom(error); }
    } });
}

export function createWorkflowActionExecutor(runtime: WorkflowActionRuntime) {
  const execute = (actionName: string, input: unknown, caller: ActionCallerContext): Promise<unknown> => executeAction(runtime, actionName, input, caller);
  return {
    executeAction: execute,
    registerRpc(bb: BbPluginApi): void { registerWorkflowRpc(bb, execute); },
    registerTools(bb: BbPluginApi): void { registerWorkflowTools(bb, runtime, execute); } };
}
