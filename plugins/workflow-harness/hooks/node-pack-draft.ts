import type { NodePackExecutionMode, NodePackNode } from "../lib/node-pack.ts";

/** A pack never runs in the shared checkout: that is a whole-run privilege. */
export type PackWorkspaceMode = "repo_tree_readonly" | "scoped_inplace" | "worktree";

/**
 * Pure draft <-> node conversion for single-node skill packs.
 *
 * The Settings manager only ever holds strings, so every schema rule (ids,
 * kind switches, fan-out shape) is enforced here and unit-tested, never in JSX.
 */

export interface NodePackDraft {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly executionMode: NodePackExecutionMode;
  readonly kind: "agent" | "fanout";
  readonly profile: string;
  readonly workspaceMode: PackWorkspaceMode;
  readonly skills: readonly string[];
  readonly instructions: string;
  readonly maxConcurrency: number;
}

const PACK_ID = /^[a-z][a-z0-9._-]{0,63}$/u;
const NODE_ID = /^[a-z][a-z0-9_-]{0,47}$/u;

/** Lowercase, hyphenate anything a file name or node id may not contain. */
export function sanitizeId(raw: string, pattern: RegExp, limit: number): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^[^a-z0-9]+/u, "")
    .replace(/[^a-z0-9]+$/u, "");
  const bounded = cleaned.slice(0, limit).replace(/[^a-z0-9]+$/u, "");
  return pattern.test(bounded) ? bounded : "";
}

export function sanitizePackId(raw: string): string {
  return sanitizeId(raw, PACK_ID, 64) || "node-pack";
}

export function sanitizeNodeId(raw: string): string {
  return sanitizeId(raw, NODE_ID, 48) || "node";
}

/**
 * Id an extraction saves under: `<presetId>-<nodeId>`.
 *
 * Bounded to 48 characters so the id also satisfies the repository tier's
 * stricter filename grammar, and hyphenated so a dotted preset id cannot leak
 * a dot into a node id.
 */
export function extractedPackId(presetId: string, nodeId: string): string {
  return sanitizeId(`${presetId}-${nodeId}`, NODE_ID, 48) || "node-pack";
}

const DEFAULT_INPUTS = [{ as: "task", source: { kind: "run_input" } }] as const;

export function emptyDraft(): NodePackDraft {
  return {
    id: "node-pack",
    title: "新的单节点技能包",
    description: "",
    executionMode: "inline",
    kind: "agent",
    profile: "coder_fast",
    workspaceMode: "repo_tree_readonly",
    skills: [],
    instructions: "把用户这条消息里的需求当成本节点的唯一 task，只做这一件事。",
    maxConcurrency: 2,
  };
}

export function draftFromNode(
  node: NodePackNode,
  id: string,
  title: string,
  description = "",
  executionMode: NodePackExecutionMode = "inline",
): NodePackDraft {
  const seat = node.kind === "agent" ? node : node.child;
  return {
    id,
    title,
    description,
    executionMode,
    kind: node.kind,
    profile: seat.profile,
    // A lifted shared-checkout node is offered as read-only: a pack never
    // inherits the whole run's write privileges.
    workspaceMode:
      node.workspaceMode === "shared_checkout" ? "repo_tree_readonly" : node.workspaceMode,
    skills: [...seat.skills],
    instructions: seat.instructions,
    maxConcurrency: node.kind === "fanout" ? node.maxConcurrency : 2,
  };
}

/**
 * Build the node a save will persist. `previous` keeps the parts a compact
 * editor does not touch (input bindings, fan-out items and join policy).
 */
export function draftToNode(draft: NodePackDraft, previous?: NodePackNode): NodePackNode {
  const nodeId = sanitizeNodeId(draft.id);
  const label = draft.title.trim() || nodeId;
  const skills = [...draft.skills];
  const instructions = draft.instructions.trim();
  const keptInputs =
    previous?.kind === "agent" && previous.inputs.length > 0
      ? [...previous.inputs]
      : [...DEFAULT_INPUTS];
  const desc = draft.description.trim();
  if (draft.kind === "agent") {
    return {
      kind: "agent",
      id: nodeId,
      label,
      ...(desc ? { description: desc } : {}),
      profile: draft.profile,
      skills,
      workspaceMode: draft.workspaceMode,
      inputs: keptInputs,
      instructions,
    };
  }
  return {
    kind: "fanout",
    id: nodeId,
    label,
    ...(desc ? { description: desc } : {}),
    items:
      previous?.kind === "fanout"
        ? previous.items
        : { kind: "static", entries: [{ seat: "primary" }, { seat: "cross-check" }] },
    maxConcurrency: draft.maxConcurrency,
    workspaceMode: draft.workspaceMode,
    joinPolicy: previous?.kind === "fanout" ? previous.joinPolicy : "collect",
    child: {
      kind: "agent",
      label: `${label} 席位`,
      profile: draft.profile,
      skills,
      inputs:
        previous?.kind === "fanout" && previous.child.inputs.length > 0
          ? [...previous.child.inputs]
          : [...DEFAULT_INPUTS],
      instructions,
    },
  };
}

/** `saveNodePack` payload body the manager hands to the action router. */
export function draftToSaveInput(draft: NodePackDraft, previous?: NodePackNode) {
  return {
    id: sanitizePackId(draft.id),
    title: draft.title.trim(),
    executionMode: draft.executionMode,
    node: draftToNode(draft, previous),
    ...(draft.description.trim().length === 0
      ? {}
      : { description: draft.description.trim() }),
  };
}
