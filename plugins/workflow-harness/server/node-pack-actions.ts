import { nodeSkills, nodeWorkspaceMode } from "../lib/graph-ir.ts";
import {
  nodePackNodeProfile, type NodePackScope,
} from "../lib/node-pack.ts";
import type { PresetScope, WritablePresetScope } from "../lib/domain-types.ts";
import type { WorkflowRunRecord } from "../kernel/ports.ts";
import { maybe, toActionError, WorkflowActionError } from "./action-errors.ts";
import type { NodePackRecord, NodePackStore } from "./node-pack-store.ts";

/**
 * The five `node_pack.*` actions.
 *
 * They live apart from the main dispatcher so both stay readable: the store owns
 * the four scopes, and `runNodePack` owns the compiled one-node graph plus the
 * project policy proof. Nothing here can bypass either.
 */

export interface NodePackRunRequest {
  readonly id?: string;
  readonly scope?: NodePackScope;
  readonly fromPreset?: {
    readonly presetId: string;
    readonly presetScope?: PresetScope;
    readonly nodeId: string;
  };
  readonly projectId?: string;
  readonly projectKey?: string;
  readonly repoPath?: string;
  readonly hostId?: string;
  readonly environmentId?: string | null;
  readonly environmentPath?: string;
  readonly baseBranch?: string;
  readonly originThreadId?: string | null;
  readonly title?: string;
  readonly task?: string;
  readonly runInput?: Readonly<Record<string, unknown>>;
}

export interface NodePackActionRuntime {
  readonly nodePackStore: NodePackStore;
  runNodePack(
    input: NodePackRunRequest,
  ): Promise<{ readonly runId: string; readonly graphHash: string; readonly run: WorkflowRunRecord }>;
  notify(runId?: string | null): void;
}

/** Who asked, and which project tier the read or write lands in. */
export interface NodePackActionContext {
  readonly threadId?: string | null;
  readonly projectId?: string | null;
  readonly projectKey?: string;
  readonly repoPath?: string;
}

type Location = Pick<NodePackActionContext, "projectKey" | "repoPath">;

function summaryOf(pack: NodePackRecord) {
  return {
    id: pack.id,
    title: pack.title,
    ...maybe(pack.description, "description"),
    scope: pack.scope,
    executionMode: pack.executionMode,
    nodeKind: pack.node.kind,
    profile: nodePackNodeProfile(pack.node),
    workspaceMode: nodeWorkspaceMode(pack.node),
    skillCount: nodeSkills(pack.node).length,
    skills: [...nodeSkills(pack.node)],
    node: pack.node };
}

/** Run one action or return `null` when the name is not a node-pack action. */
export async function executeNodePackAction(
  runtime: NodePackActionRuntime,
  actionName: string,
  input: Record<string, unknown>,
  context: NodePackActionContext,
): Promise<unknown> {
  const location: Location = {
    ...maybe(context.projectKey, "projectKey"),
    ...maybe(context.repoPath, "repoPath") };
  switch (actionName) {
    case "node_pack.list": {
      const scope = input["scope"] as NodePackScope | undefined;
      const packs = await runtime.nodePackStore.listResolvedNodePacks(
        location.projectKey,
        location.repoPath,
      );
      return {
        packs: packs
          .filter((pack) => scope === undefined || pack.scope === scope)
          .slice(0, 256)
          .map(summaryOf) };
    }
    case "node_pack.get": {
      const pack = await runtime.nodePackStore.getNodePack(String(input["id"]), {
        ...maybe(input["scope"] as NodePackScope | undefined, "scope"),
        ...location,
      });
      if (!pack) throw new WorkflowActionError("NODE_PACK_NOT_FOUND", String(input["id"]));
      return {
        pack: {
          id: pack.id,
          title: pack.title,
          ...maybe(pack.description, "description"),
          scope: pack.scope,
          executionMode: pack.executionMode,
          node: pack.node,
        },
      };
    }
    case "node_pack.save": {
      try {
        const saved = await runtime.nodePackStore.saveNodePack({
          id: String(input["id"]),
          title: String(input["title"]),
          ...maybe(input["description"] as string | undefined, "description"),
          scope: input["scope"] as WritablePresetScope,
          executionMode: input["executionMode"] as never,
          node: input["node"] as never,
          ...maybe(input["overwrite"] as boolean | undefined, "overwrite"),
          ...location,
        });
        runtime.notify();
        return { id: saved.id, scope: saved.scope, savedAt: saved.savedAt };
      } catch (error) {
        throw toActionError(error);
      }
    }
    case "node_pack.delete": {
      try {
        const deleted = await runtime.nodePackStore.deleteNodePack({
          id: String(input["id"]),
          scope: input["scope"] as WritablePresetScope,
          ...location,
        });
        runtime.notify();
        return deleted;
      } catch (error) {
        throw toActionError(error);
      }
    }
    case "node_pack.run": {
      const projectId =
        (input["projectId"] as string | undefined) ??
        context.projectId ??
        context.projectKey;
      if (!projectId) throw new WorkflowActionError("PROJECT_ID_REQUIRED");
      try {
        const result = await runtime.runNodePack({
          ...maybe(input["id"] as string | undefined, "id"),
          ...maybe(input["scope"] as NodePackScope | undefined, "scope"),
          ...maybe(input["fromPreset"] as NodePackRunRequest["fromPreset"], "fromPreset"),
          projectId,
          ...location,
          ...maybe(input["hostId"] as string | undefined, "hostId"),
          ...maybe(input["environmentId"] as string | null | undefined, "environmentId"),
          ...maybe(input["environmentPath"] as string | undefined, "environmentPath"),
          ...maybe(input["baseBranch"] as string | undefined, "baseBranch"),
          originThreadId:
            input["originThreadId"] !== undefined
              ? (input["originThreadId"] as string | null)
              : (context.threadId ?? null),
          ...maybe(input["title"] as string | undefined, "title"),
          ...maybe(input["task"] as string | undefined, "task"),
          runInput:
            (input["runInput"] as Readonly<Record<string, unknown>> | undefined) ?? {},
        });
        runtime.notify(result.runId);
        return {
          runId: result.runId,
          graphHash: result.graphHash,
          status: result.run.status,
          graph: result.run.graph,
        };
      } catch (error) {
        throw toActionError(error);
      }
    }
    default:
      return null;
  }
}
