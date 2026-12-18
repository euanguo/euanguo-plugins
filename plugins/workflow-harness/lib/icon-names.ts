/**
 * Icon names this plugin registers, in one place.
 *
 * Kept out of the `.tsx` glyph module so the server (mention rows) and the
 * composer share the exact same names without importing React.
 */

export const WORKFLOW_ICON_NAMES = {
  mark: "workflow-harness-mark",
  node: "workflow-harness-node",
  play: "workflow-harness-play",
  pause: "workflow-harness-pause",
  stop: "workflow-harness-stop",
  sparkles: "workflow-harness-sparkles",
  gate: "workflow-harness-gate",
  retry: "workflow-harness-retry",
  save: "workflow-harness-save" } as const;

export type WorkflowIconName =
  (typeof WORKFLOW_ICON_NAMES)[keyof typeof WORKFLOW_ICON_NAMES];

/** The full-workflow mark (three nodes and a merge). */
export const WORKFLOW_MARK_ICON: WorkflowIconName = WORKFLOW_ICON_NAMES.mark;
/** A single node: the glyph for standalone skill packs. */
export const WORKFLOW_NODE_ICON: WorkflowIconName = WORKFLOW_ICON_NAMES.node;
