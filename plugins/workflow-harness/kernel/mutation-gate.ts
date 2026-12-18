import { z } from "zod";
import { CheckLedgerEntrySchema } from "../lib/domain-types.ts";
import {
  canonicalJsonStringify, isProjectGatesNode, type WorkflowGraph, type WorkflowNodeSpec,
} from "../lib/graph-ir.ts";
import { computeDominators, indexGraph } from "../lib/graph-query.ts";
import type { NodeId } from "../lib/ids.ts";
import { globMatches } from "../lib/scope-glob.ts";
import type { KernelPorts, WorkflowRunRecord } from "./ports.ts";

/**
 * One physical gate for every HEAD write.
 *
 * A prompt can ask a model to run the checks; only this module decides whether
 * a commit, a merge, or a rollback is allowed to move HEAD, and it re-reads the
 * ledger, the tree fingerprint, the protected globs, and the anti-goodhart scan
 * at the moment of the write. "It passed earlier" is never enough evidence.
 */

export type MutationKind =
  | "git_local_commit" | "merge_worktrees" | "merge_selected_worktree" | "rollback";

export type MutationBlockCode =
  | "allowed" | "blocked_checkout_locked" | "blocked_unconfigured" | "gate_not_dominating"
  | "gate_failed" | "ledger_command_set_mismatch" | "stale_ledger_fingerprint"
  | "protected_glob_touched" | "anti_goodhart_violation";

export interface MutationDecision {
  readonly allowed: boolean; readonly code: MutationBlockCode; readonly message: string;
  readonly ledger: z.infer<typeof CheckLedgerEntrySchema> | null;
  readonly files: readonly string[];
}

/** What a `project_gates` execution records; re-parsed, never trusted. */
export const GateProofSchema = z.strictObject({
  ledger: CheckLedgerEntrySchema,
  commands: z.array(z.string().min(1).max(1000)).min(0).max(32),
  executedCount: z.number().int().min(0),
});

export type GateProof = z.infer<typeof GateProofSchema>;

/**
 * Canonical command-set digest. The host **must** compute the same value for
 * the ledger it returns; trimming and canonical JSON are the whole contract.
 */
export function commandSetHash(ports: KernelPorts, commands: readonly string[]): string {
  return ports.hash.sha256Hex(canonicalJsonStringify(commands.map((command) => command.trim())));
}

const CheckoutLockSchema = z.strictObject({
  runId: z.string().min(1), token: z.string().min(1), acquiredAt: z.number().int().nonnegative(),
});

export function checkoutLockKey(projectKey: string): string {
  return `checkout_lock:${projectKey}`;
}

/** Per-project exclusive checkout lock; the engine holds it across a write. */
export async function acquireCheckoutLock(
  ports: KernelPorts, run: Pick<WorkflowRunRecord, "id" | "projectKey">, token: string,
): Promise<boolean> {
  const key = checkoutLockKey(run.projectKey);
  const current = CheckoutLockSchema.safeParse(await ports.store.getConfig(key));
  if (current.success && current.data.runId !== run.id) return false;
  await ports.store.setConfig(key, { runId: run.id, token, acquiredAt: ports.clock.nowMs() });
  return true;
}

export async function releaseCheckoutLock(
  ports: KernelPorts, run: Pick<WorkflowRunRecord, "id" | "projectKey">,
): Promise<void> {
  const key = checkoutLockKey(run.projectKey);
  const current = CheckoutLockSchema.safeParse(await ports.store.getConfig(key));
  if (current.success && current.data.runId === run.id) await ports.store.setConfig(key, null);
}

export interface MutationGateInput {
  readonly run: WorkflowRunRecord; readonly graph: WorkflowGraph; readonly kind: MutationKind;
  readonly nodeId: NodeId; readonly allowedScope: readonly string[];
  readonly justifications: readonly string[];
  readonly base: "run_base" | "last_checkpoint";
  readonly checkoutLockToken: string;
}

interface GateCandidate {
  readonly tier: "fast" | "milestone" | "holdout"; readonly proof: GateProof; readonly executedAt: number;
}

async function latestGateProof(
  ports: KernelPorts, runId: string, gateNodeId: NodeId,
): Promise<{ proof: GateProof; executedAt: number } | null> {
  const rows = (await ports.store.listNodeExecutions(runId))
    .filter((row) => row.nodeId === gateNodeId && row.status === "passed")
    .sort((left, right) => (left.finishedAt ?? 0) - (right.finishedAt ?? 0));
  const latest = rows[rows.length - 1];
  if (!latest) return null;
  const parsed = GateProofSchema.safeParse(latest.output);
  if (!parsed.success) return null;
  return { proof: parsed.data, executedAt: latest.finishedAt ?? 0 };
}

function fingerprintDrifted(
  recorded: GateProof["ledger"]["treeFingerprint"], current: GateProof["ledger"]["treeFingerprint"],
): boolean {
  return recorded.statusDigest !== current.statusDigest ||
    recorded.ignoredDigest !== current.ignoredDigest ||
    recorded.untrackedDigest !== current.untrackedDigest ||
    recorded.gitMetaDigest !== current.gitMetaDigest ||
    recorded.externalSpecDigest !== current.externalSpecDigest ||
    recorded.entryCount !== current.entryCount;
}

function block(
  code: MutationBlockCode, message: string, ledger: GateProof["ledger"] | null, files: readonly string[] = [],
): MutationDecision {
  return { allowed: false, code, message, ledger, files };
}

async function gateCandidates(
  ports: KernelPorts, input: MutationGateInput,
): Promise<GateCandidate[]> {
  const index = indexGraph(input.graph);
  const dominating = computeDominators(index, input.graph.entryNodeId).get(input.nodeId);
  if (!dominating) return [];
  const candidates: GateCandidate[] = [];
  for (const gateId of dominating) {
    if (gateId === input.nodeId) continue;
    const gateNode: WorkflowNodeSpec | undefined = index.nodeMap.get(gateId);
    if (!gateNode || !isProjectGatesNode(gateNode)) continue;
    if (gateNode.kind !== "host_exec" || gateNode.operation.kind !== "project_gates") continue;
    const proof = await latestGateProof(ports, input.run.id, gateId);
    if (proof) {
      candidates.push({ tier: gateNode.operation.tier, proof: proof.proof, executedAt: proof.executedAt });
    }
  }
  return candidates.sort((left, right) => right.executedAt - left.executedAt);
}

/**
 * Verify a HEAD-mutating operation.
 *
 * Order matters: the write lock, then the ledger's existence and freshness,
 * then the redlines. Each failing step returns a distinct code so the UI can
 * explain exactly which wall stopped the mutation.
 */
export async function verifyMutation(
  ports: KernelPorts, input: MutationGateInput,
): Promise<MutationDecision> {
  const lock = CheckoutLockSchema.safeParse(await ports.store.getConfig(checkoutLockKey(input.run.projectKey)));
  if (!lock.success || lock.data.runId !== input.run.id || lock.data.token !== input.checkoutLockToken) {
    return block("blocked_checkout_locked", "the checkout write lock is not held by this run", null);
  }
  // A rollback exists to undo a bad write; demanding the ledger it is undoing
  // would deadlock recovery, so the lock alone authorizes it.
  if (input.kind === "rollback") {
    return { allowed: true, code: "allowed", message: "rollback authorized by the checkout write lock", ledger: null, files: [] };
  }

  const gate = (await gateCandidates(ports, input))[0];
  if (!gate) {
    return block("gate_not_dominating", `no passed project_gates execution dominates "${input.nodeId}"`, null);
  }
  const policyCommands = input.run.policy.gates[gate.tier] ?? [];
  if (policyCommands.length === 0) {
    return block("blocked_unconfigured", `gate tier "${gate.tier}" has no configured commands`, gate.proof.ledger);
  }
  if (gate.proof.executedCount <= 0 || gate.proof.commands.length === 0) {
    return block("blocked_unconfigured", "the gate ledger recorded zero executed commands", gate.proof.ledger);
  }
  if (gate.proof.executedCount !== gate.proof.commands.length) {
    return block("blocked_unconfigured", "the gate ledger executed-count does not match its command set", gate.proof.ledger);
  }
  const expected = commandSetHash(ports, policyCommands);
  if (gate.proof.ledger.commandSetHash !== expected || commandSetHash(ports, gate.proof.commands) !== expected) {
    return block("ledger_command_set_mismatch", "the ledger was produced by a different command set than the policy requires", gate.proof.ledger);
  }
  if (gate.proof.ledger.exitCode !== 0 || gate.proof.ledger.timedOut) {
    return block("gate_failed", `the gate exited ${gate.proof.ledger.exitCode}`, gate.proof.ledger);
  }

  const current = await ports.host.captureWorkspaceFingerprint({
    repoPath: input.run.environmentPath, workspaceMode: "shared_checkout",
  });
  if (fingerprintDrifted(gate.proof.ledger.treeFingerprint, current)) {
    return block("stale_ledger_fingerprint", "the tree changed after the gate ran; re-run project_gates", gate.proof.ledger);
  }

  const diff = await ports.host.readDiff({
    repoPath: input.run.environmentPath, base: input.base, mode: "stat",
  });
  const protectedHit = diff.filesChanged.filter((file) =>
    input.run.policy.protectedGlobs.some((glob) => globMatches(glob, file)));
  if (protectedHit.length > 0) {
    return block("protected_glob_touched", `protected paths changed: ${protectedHit.join(", ")}`, gate.proof.ledger, protectedHit);
  }

  const guard = await ports.host.evaluateAntiGoodhart({
    repoPath: input.run.environmentPath, base: input.base,
    scopeGlobs: [...input.allowedScope], justifications: [...input.justifications],
  });
  if (!guard.ok) {
    return block(
      "anti_goodhart_violation",
      guard.violations.map((violation) => `${violation.ruleId}: ${violation.message}`).join("; "),
      gate.proof.ledger, guard.violations.map((violation) => violation.path),
    );
  }
  return {
    allowed: true, code: "allowed", message: `gate tier "${gate.tier}" authorized the mutation`,
    ledger: gate.proof.ledger, files: diff.filesChanged,
  };
}
