import { z } from "zod";
import { nodeSkills, type WorkflowGraph } from "./graph-ir.ts";
import { NodeIdSchema, PresetIdSchema } from "./ids.ts";
import {
  AgentNodeSpecSchema,
  FanoutNodeSpecSchema,
  type InputSource,
} from "./node-schemas.ts";
import { isClassBOrchestratorSkill } from "./policy-schema.ts";

/**
 * Single-node skill packs: one runnable node, bundled with its own skills,
 * instructions, profile, and workspace policy.
 *
 * A pack is either driven inline (the mention resolves to an instruction block
 * carrying every bundled skill) or handed to the engine as a one-node graph.
 * The pack itself is pure data, so the composer, the store, and the action
 * router share one shape and can never drift.
 */

export const NodePackExecutionModeSchema = z.enum(["inline", "harness_run"]);

export type NodePackExecutionMode = z.infer<typeof NodePackExecutionModeSchema>;

/** Only leaves are packable: a router or gate alone is not a task. */
export const NodePackNodeSchema = z.discriminatedUnion("kind", [
  AgentNodeSpecSchema,
  FanoutNodeSpecSchema,
]);

export type NodePackNode = z.infer<typeof NodePackNodeSchema>;

export const WorkflowNodePackSchema = z.strictObject({
  schemaVersion: z.literal(1),
  /** Pack id; also the filename stem in every file-backed scope. */
  id: PresetIdSchema,
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(400).optional(),
  executionMode: NodePackExecutionModeSchema.default("inline"),
  node: NodePackNodeSchema,
});

export type WorkflowNodePack = z.infer<typeof WorkflowNodePackSchema>;

/** Physical pack scopes; `builtin` is bundled read-only. */
export const NODE_PACK_SCOPES = ["builtin", "global", "project_external", "project_repo"] as const;

export const NodePackScopeSchema = z.enum(NODE_PACK_SCOPES);

export type NodePackScope = z.infer<typeof NodePackScopeSchema>;

export const CLASS_B_SKILL_IN_NODE_PACK = "CLASS_B_SKILL_IN_NODE_PACK";

export function isNodePackScope(value: string): value is NodePackScope {
  return (NODE_PACK_SCOPES as readonly string[]).includes(value);
}

/** Profile the pack's seat resolves through: the child template for fan-out. */
export function nodePackNodeProfile(node: NodePackNode): string {
  return node.kind === "agent" ? node.profile : node.child.profile;
}

/**
 * A pack may only mount atomic skills. An orchestrator skill on a leaf would
 * recurse into orchestration from inside a single node, so it fails closed here
 * (and again in the static policy proof of the compiled graph).
 */
export function assertNodePackAtomicSkills(node: NodePackNode): void {
  const refused = nodeSkills(node).filter((skill) =>
    isClassBOrchestratorSkill(skill),
  );
  if (refused.length === 0) return;
  throw new Error(
    `${CLASS_B_SKILL_IN_NODE_PACK}: a leaf node pack may only mount atomic skills; refused ${refused.join(", ")}`,
  );
}

/** Compile a pack into the one-node graph the engine runs. */
export function compileNodePackToGraph(pack: WorkflowNodePack): WorkflowGraph {
  return {
    schemaVersion: 1,
    id: pack.id,
    title: pack.title,
    ...(pack.description === undefined ? {} : { description: pack.description }),
    entryNodeId: pack.node.id,
    nodes: [pack.node],
    edges: [],
  };
}

/** Deterministic graph id for a node lifted out of a preset (≤ 80 chars). */
export function liftedNodeGraphId(presetId: string, nodeId: string): string {
  const cleaned = `${presetId}-${nodeId}`.replace(/[^a-z0-9._-]/gu, "-");
  return cleaned.replace(/^[^a-z0-9]+/u, "").slice(0, 80) || "node";
}

/**
 * Inputs a one-node run can still satisfy.
 *
 * A lifted node keeps its `task` binding and drops everything that pointed at a
 * sibling node (`node_output`, a per-visit git diff): in a one-node graph those
 * references are dangling by construction, and silently keeping them would make
 * every mid-workflow step fail its policy proof.
 */
function keepsInput(binding: { readonly source: InputSource }): boolean {
  const { source } = binding;
  if (source.kind === "node_output") return false;
  return !(source.kind === "git_diff" && typeof source.base === "object");
}

/** The node as it can actually run alone; refuses shapes that need a graph. */
function liftNode(node: NodePackNode): NodePackNode {
  if (node.kind === "agent") {
    const inputs = node.inputs.filter(keepsInput);
    return inputs.length === node.inputs.length ? node : { ...node, inputs };
  }
  if (node.items.kind === "from_output") {
    throw new Error(
      `NODE_PACK_NODE_NOT_RUNNABLE: fan-out items come from node ${JSON.stringify(node.items.nodeId)}`,
    );
  }
  if (node.joinPolicy === "merge_worktrees") {
    throw new Error(
      "NODE_PACK_NODE_NOT_RUNNABLE: a worktree merge needs its own gate proof, so it cannot run as one node",
    );
  }
  return { ...node, child: { ...node.child, inputs: node.child.inputs.filter(keepsInput) } };
}

/** Compile one preset node into the one-node graph a single-step run executes. */
export function compileLiftedNodeToGraph(
  preset: { readonly id: string; readonly title: string },
  node: NodePackNode,
): WorkflowGraph {
  const lifted = liftNode(node);
  return {
    schemaVersion: 1,
    id: liftedNodeGraphId(preset.id, lifted.id),
    title: `${preset.title} · ${lifted.label}`.slice(0, 160),
    entryNodeId: lifted.id,
    nodes: [lifted],
    edges: [],
  };
}

/** The five mention shapes the composer pill can carry. */
export const WORKFLOW_MENTION_KINDS = [
  "node",
  "node-run",
  "preset",
  "preset-node",
  "preset-node-run",
] as const;

export type WorkflowMentionKind = (typeof WORKFLOW_MENTION_KINDS)[number];

export interface WorkflowMentionRef {
  readonly kind: WorkflowMentionKind;
  readonly scope: NodePackScope;
  /** Pack id for `node*`, preset id for `preset*`. */
  readonly id: string;
  /** Present only for `preset-node` and `preset-node-run`. */
  readonly nodeId?: string;
  /** Project key for the two project tiers, dropped for builtin/global. */
  readonly projectKey?: string;
}

const PROJECT_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u;

function isMentionKind(value: string): value is WorkflowMentionKind {
  return (WORKFLOW_MENTION_KINDS as readonly string[]).includes(value);
}

/**
 * Wire id the host namespaces as `workflow-harness:<id>`.
 *
 * `node:<scope>:<id>[@<projectKey>]`, `node-run:<scope>:<id>`,
 * `preset:<scope>:<id>`, and `preset-node[-run]:<scope>:<presetId>:<nodeId>`.
 * A project key is only appended for a project tier, so the same global pack
 * always produces the same id.
 */
export function encodeWorkflowMentionId(ref: WorkflowMentionRef): string {
  const scope = NodePackScopeSchema.parse(ref.scope);
  const id = PresetIdSchema.parse(ref.id);
  // A project key is only meaningful on a project tier, and only there does it
  // appear in the id: the same global pack always encodes the same way.
  const projectTier = scope === "project_external" || scope === "project_repo";
  const suffix =
    ref.projectKey !== undefined && projectTier ? `@${assertProjectKey(ref.projectKey)}` : "";
  if (ref.kind === "preset-node" || ref.kind === "preset-node-run") {
    const nodeId = NodeIdSchema.parse(ref.nodeId ?? "");
    return `${ref.kind}:${scope}:${id}:${nodeId}${suffix}`;
  }
  return `${ref.kind}:${scope}:${id}${suffix}`;
}

function assertProjectKey(projectKey: string): string {
  if (!PROJECT_KEY_PATTERN.test(projectKey)) {
    throw new Error(`INVALID_PROJECT_KEY: ${JSON.stringify(projectKey)}`);
  }
  return projectKey;
}

/** Inverse of {@link encodeWorkflowMentionId}; `null` for anything else. */
export function parseWorkflowMentionId(raw: string): WorkflowMentionRef | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const at = trimmed.lastIndexOf("@");
  const body = at === -1 ? trimmed : trimmed.slice(0, at);
  const projectKey = at === -1 ? undefined : trimmed.slice(at + 1);
  if (projectKey !== undefined && !PROJECT_KEY_PATTERN.test(projectKey)) {
    return null;
  }
  const [kind = "", scope = "", ...rest] = body.split(":");
  if (!isMentionKind(kind) || !isNodePackScope(scope)) return null;
  const presetNode = kind === "preset-node" || kind === "preset-node-run";
  if (rest.length !== (presetNode ? 2 : 1)) return null;
  const [id, nodeId] = rest;
  if (id === undefined || !PresetIdSchema.safeParse(id).success) return null;
  if (presetNode && !NodeIdSchema.safeParse(nodeId ?? "").success) return null;
  return {
    kind,
    scope,
    id,
    ...(nodeId === undefined ? {} : { nodeId }),
    ...(projectKey === undefined ? {} : { projectKey }),
  };
}

/** Mode a mention runs in: `-run` always means the engine, never inline. */
export function mentionExecutionMode(
  kind: WorkflowMentionKind,
  packMode: NodePackExecutionMode = "inline",
): NodePackExecutionMode {
  if (kind === "node-run" || kind === "preset-node-run") return "harness_run";
  return kind === "node" ? packMode : "inline";
}
