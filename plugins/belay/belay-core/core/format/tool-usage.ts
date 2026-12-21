/**
 * Canonical, one-line action signatures for every Belay agent tool.
 * Shared verbatim by the MCP server and the BB plugin so a validation failure can
 * self-heal the caller with `usage: <signature>` instead of a bare error.
 */
const BELAY_TOOL_ACTION_USAGE: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  belay_session: {
    init: 'belay_session(action="init", title=<string>, targetBranch?)',
    status: 'belay_session(action="status", sessionId?)',
    list: 'belay_session(action="list", limit?)',
    finish:
      'belay_session(action="finish", status="completed"|"paused"|"abandoned", sessionId?, summary?)',
    skills: 'belay_session(action="skills", op="list"|"audit", dirPath?, includeGlobal?)',
    resume:
      'belay_session(action="resume", sessionId?, format?="concise"|"detailed", minBlockingSeverity?)',
    decision_add:
      'belay_session(action="decision_add", decision={kind,outcome,reversibility,title,rationale}, sessionId?)',
    decision_list:
      'belay_session(action="decision_list", sessionId?, kind?, outcome?, reversibility?, onlyActive?, limit?)',
  },
  belay_verify: {
    audit: 'belay_verify(action="audit", baseRef?, scopeGlobs?, strictLangs?)',
    gate_run:
      'belay_verify(action="gate_run", tier="fast"|"milestone"|"holdout", waitSec?, force?)',
    gate_status: 'belay_verify(action="gate_status", ledgerId?)',
    gate_cancel: 'belay_verify(action="gate_cancel", ledgerId)',
    scenario_add:
      'belay_verify(action="scenario_add", scenarioId, title, expectedProducer, requiredChecks[])',
    scenario_list: 'belay_verify(action="scenario_list", sessionId?)',
    accept_run: 'belay_verify(action="accept_run", scenarioId, producerId)',
    accept_verify: 'belay_verify(action="accept_verify", scenarioId, receiptPath, artifactPath?)',
  },
  belay_review: {
    start:
      'belay_review(action="start", seats=[{seatKey,providerId,model}], isolationMode?, mode?, softTimeoutMin?, hardTimeoutMin?, diffScope?)',
    status: 'belay_review(action="status", roundId?)',
    cancel: 'belay_review(action="cancel", roundId, reason?)',
    findings: 'belay_review(action="findings", status?, severity?, findingKey?, lens?, limit?)',
    dispute: 'belay_review(action="dispute", findingKey, reason)',
  },
  belay_workspace: {
    fingerprint: 'belay_workspace(action="fingerprint")',
    checkpoint: 'belay_workspace(action="checkpoint", label?)',
    rollback: 'belay_workspace(action="rollback", targetSha?)',
    worktree_create: 'belay_workspace(action="worktree_create", label, baseRef?)',
    worktree_list: 'belay_workspace(action="worktree_list")',
    worktree_merge:
      'belay_workspace(action="worktree_merge", worktreeId, message?, expectedHeadSha?)',
    worktree_cleanup:
      'belay_workspace(action="worktree_cleanup", worktreeId, deleteBranch?, force?)',
    commit:
      'belay_workspace(action="commit", message, paths?, expectedHeadSha?, justifications?, reversibility?)',
    verify_tree:
      'belay_workspace(action="verify_tree", expectedTreeSha, expectedTreeContentDigest?)',
    debt_add: 'belay_workspace(action="debt_add", kind, scopeRef, reason)',
    debt_list: 'belay_workspace(action="debt_list", onlyOpen?)',
  },
};

const SUBMIT_REVIEW_USAGE =
  'belay_submit_review(roundId, seatKey, verdict="pass"|"fail", summary, findings[], closures[], disproofs[])';

function toolLevelUsage(tool: string, actions: Readonly<Record<string, string>>): string {
  const names = Object.keys(actions)
    .map((name) => `"${name}"`)
    .join("|");
  return `${tool}(action=${names}, ...)`;
}

/**
 * Returns the exact 1-line call signature for `tool`/`action`.
 * - Known pair → the canonical signature.
 * - Missing/unknown `action` on a known multi-action tool → a 1-line action list (self-heal).
 * - Unknown `tool` → `undefined` (callers then omit the `usage:` hint).
 */
export function getBelayToolActionUsage(tool: string, action?: string): string | undefined {
  if (tool === "belay_submit_review") return SUBMIT_REVIEW_USAGE;
  const actions = BELAY_TOOL_ACTION_USAGE[tool];
  if (actions === undefined) return undefined;
  if (action !== undefined) {
    const known = actions[action];
    if (known !== undefined) return known;
  }
  return toolLevelUsage(tool, actions);
}
