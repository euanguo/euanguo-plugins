import { readConditionPath, type FanoutNodeSpec } from "../../lib/graph-ir.ts";
import { ReviewVerdictOutputSchema, type ReviewVerdictOutput } from "../../lib/domain-types.ts";
import { firstScopeOverlap } from "../../lib/scope-glob.ts";
import { verifyMutation } from "../mutation-gate.ts";
import { compilePrompt } from "../prompt-compiler.ts";
import {
  parseFindingState, reduceReviewVerdict, type FindingState,
} from "../reducers/finding-reducer.ts";
import type { WorkflowArtifactRecord, WorkflowWorktreeRecord } from "../ports.ts";
import { nodeOutputAt, type RunState } from "../state.ts";
import type { ModelSelectionSuccess } from "../broker.ts";
import { createRegisteredWorktree, resolveNodeSkills, selectSeat, worktreeBranchName } from "./agent.ts";
import { artifactFor, failure, pass, type ExecutorContext, type ExecutorOutcome } from "./types.ts";

/**
 * Bounded parallel seats with a host-verified join.
 *
 * Every seat gets its own vendor (a blind panel that agrees with itself proves
 * nothing), its own workspace, and its own recorded worktree row. The join is
 * the guarded part: `scoped_inplace` siblings must still match the hashes they
 * froze at submission, merges go through the single MutationGate, and a
 * `keep_worktrees` join leaves the trees on disk for a later selection.
 */

interface SeatPlan {
  readonly itemKey: string; readonly entry: Readonly<Record<string, unknown>>;
  readonly index: number; readonly scope: readonly string[];
}

interface SeatResult {
  readonly itemKey: string; readonly status: "passed" | "failed"; readonly output: string;
  readonly error?: string; readonly vendorFamily: string | null; readonly quotaPoolKey: string | null;
  readonly worktreePath: string | null; readonly hashes: Readonly<Record<string, string>> | null;
}

function resolveItems(
  state: RunState, node: FanoutNodeSpec,
): readonly Readonly<Record<string, unknown>>[] | null {
  if (node.items.kind === "static") return node.items.entries;
  const picked = readConditionPath(nodeOutputAt(state, node.items.nodeId, "latest"), node.items.path);
  if (!Array.isArray(picked)) return null;
  return picked.map((entry) =>
    typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : { value: entry });
}

function seatScopes(
  node: FanoutNodeSpec, item: Readonly<Record<string, unknown>>, index: number,
): readonly string[] | null {
  const binding = node.childScopeBinding;
  if (!binding) return [];
  if (binding.kind === "static_per_item") return binding.scopes[index] ?? null;
  const picked = readConditionPath(item, binding.field);
  if (!Array.isArray(picked) || picked.length === 0) return null;
  return picked.map((value) => String(value));
}

function itemKeyOf(entry: Readonly<Record<string, unknown>>, index: number): string {
  for (const key of ["seat", "itemKey", "key", "id"]) {
    const value = entry[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return `item-${index}`;
}

function chunk<T>(values: readonly T[], size: number): readonly (readonly T[])[] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) result.push(values.slice(index, index + size));
  return result;
}

async function settleThread(
  ctx: ExecutorContext, threadId: string, inlineOutput: string | undefined,
): Promise<{ status: "idle" | "error" | "missing"; output: string }> {
  if (inlineOutput !== undefined) return { status: "idle", output: inlineOutput };
  for (let poll = 0; poll < 240; poll += 1) {
    const snapshot = await ctx.ports.threads.get(threadId);
    if (snapshot.status !== "running") return { status: snapshot.status, output: snapshot.output ?? "" };
    await ctx.ports.clock.sleep(250);
  }
  return { status: "error", output: "" };
}

function seatFailure(
  itemKey: string, error: string, worktreePath: string | null = null,
  vendorFamily: string | null = null, quotaPoolKey: string | null = null,
): SeatResult {
  return { itemKey, status: "failed", output: "", error, vendorFamily, quotaPoolKey, worktreePath, hashes: null };
}

async function runSeat(
  ctx: ExecutorContext, node: FanoutNodeSpec, plan: SeatPlan,
  seat: { readonly ok: true; readonly value: ModelSelectionSuccess } | { readonly ok: false; readonly error: string },
): Promise<SeatResult> {
  const run = ctx.state.run;
  const child = node.child;
  if (!seat.ok) return seatFailure(plan.itemKey, seat.error);

  const { candidate, vendorFamily, quotaPoolKey, degraded } = seat.value;
  await ctx.emit(`fanout:${ctx.exec.id}:${plan.itemKey}:seat`, "fanout_seat_selected", {
    nodeId: node.id, itemKey: plan.itemKey, providerId: candidate.providerId,
    model: candidate.model, vendorFamily, quotaPoolKey, degraded,
  });
  if (degraded) {
    await ctx.emit(`fanout:${ctx.exec.id}:${plan.itemKey}:non_heterogeneous_degraded`,
      "non_heterogeneous_degraded", { nodeId: node.id, itemKey: plan.itemKey });
  }

  const seatExecId = `${ctx.exec.id}:${plan.itemKey}`;
  let workspacePath = run.environmentPath;
  let branch: string | null = null;
  if (node.workspaceMode === "worktree") {
    const created = await createRegisteredWorktree({
      ports: ctx.ports, state: ctx.state, execId: seatExecId, nodeId: node.id,
      itemKey: plan.itemKey, branch: worktreeBranchName(run.id, plan.itemKey, ctx.ports.hash),
      seedMode: node.worktreeSeedMode ?? "head",
    });
    workspacePath = created.path;
    branch = created.branch;
  }
  const seatWorktree = node.workspaceMode === "worktree" ? workspacePath : null;

  const skills = await resolveNodeSkills(ctx.ports, ctx.state, child.skills);
  if (skills.length !== child.skills.length) {
    return seatFailure(plan.itemKey, "skill_unresolved", seatWorktree, vendorFamily, quotaPoolKey);
  }
  const prompt = await compilePrompt({
    ports: ctx.ports, state: ctx.state, label: `${child.label} · ${plan.itemKey}`,
    instructions: `${child.instructions}\n\n# Item\n${JSON.stringify(plan.entry)}`,
    inputs: child.inputs, skills,
    workspace: { mode: node.workspaceMode, path: workspacePath, allowedScope: plan.scope, branch },
    nodeExecId: ctx.exec.id, visitIndex: ctx.visitIndex, attempt: ctx.exec.attempt,
    fence: ctx.fence, itemKey: plan.itemKey,
  });
  const handle = await ctx.ports.threads.spawn({
    runId: run.id, nodeExecId: seatExecId, title: `${run.title} · ${node.label} · ${plan.itemKey}`,
    prompt: prompt.prompt, providerId: candidate.providerId, model: candidate.model,
    reasoningLevel: candidate.reasoningLevel, skills, nonce: ctx.ports.hash.randomNonce(),
    parentThreadId: run.originThreadId,
    projectId: run.projectId, environmentId: run.environmentId, hostId: run.hostId,
    workspaceMode: node.workspaceMode, workspacePath, visitIndex: ctx.visitIndex, attempt: ctx.exec.attempt,
  });
  const settled = await settleThread(ctx, handle.threadId, handle.output);
  if (settled.status !== "idle") {
    return seatFailure(plan.itemKey, `seat_thread_${settled.status}`, seatWorktree, vendorFamily, quotaPoolKey);
  }

  let hashes: Record<string, string> | null = null;
  if (node.workspaceMode === "scoped_inplace") {
    const captured = await ctx.ports.host.captureScopedFileHashes({
      repoPath: run.environmentPath, scopes: [...plan.scope], includeUntracked: true,
    });
    hashes = {};
    for (const file of captured.files) hashes[file.path] = file.sha256;
  }
  return {
    itemKey: plan.itemKey, status: "passed", output: settled.output,
    vendorFamily, quotaPoolKey, worktreePath: seatWorktree, hashes,
  };
}

/**
 * The sibling barrier: no seat may have moved a file another seat froze.
 *
 * A missing snapshot is as fatal as a changed hash — "I could not verify" is a
 * rejection, not a pass.
 */
async function verifyFrontier(
  ctx: ExecutorContext, node: FanoutNodeSpec, plans: readonly SeatPlan[], results: readonly SeatResult[],
): Promise<string | null> {
  if (node.workspaceMode !== "scoped_inplace") return null;
  for (const [index, left] of plans.entries()) {
    for (const [otherIndex, right] of plans.entries()) {
      if (index === otherIndex) continue;
      const overlap = firstScopeOverlap(left.scope, right.scope);
      if (overlap) return `frontier_scope_overlap: ${overlap.left} / ${overlap.right}`;
    }
  }
  const barrier = await ctx.ports.host.captureScopedFileHashes({
    repoPath: ctx.state.run.environmentPath, scopes: plans.flatMap((plan) => plan.scope),
    includeUntracked: true,
  });
  const current = new Map(barrier.files.map((file) => [file.path, file.sha256]));
  for (const result of results) {
    if (!result.hashes) return `frontier_missing_snapshot: ${result.itemKey}`;
    for (const [path, sha] of Object.entries(result.hashes)) {
      const now = current.get(path);
      if (now === undefined) return `frontier_missing_file: ${path}`;
      if (now !== sha) return `frontier_tamper: ${path}`;
    }
  }
  return null;
}

async function markWorktrees(
  ctx: ExecutorContext, itemKeys: readonly string[],
  state: WorkflowWorktreeRecord["state"], headSha: string | null,
): Promise<void> {
  for (const record of await ctx.ports.store.listWorktrees(ctx.state.run.id)) {
    if (!record.itemKey || !itemKeys.includes(record.itemKey) || record.state === "cleaned") continue;
    await ctx.ports.store.putWorktree({
      ...record, state, headSha: headSha ?? record.headSha, updatedAt: ctx.ports.clock.nowMs(),
    });
  }
}

/** `merge_worktrees` cannot bypass the one gate: every merge is verified. */
async function mergeSeats(
  ctx: ExecutorContext, node: FanoutNodeSpec, plans: readonly SeatPlan[], results: readonly SeatResult[],
): Promise<ExecutorOutcome | null> {
  if (node.joinPolicy !== "merge_worktrees") return null;
  const run = ctx.state.run;
  const allowedScope = plans.flatMap((plan) => plan.scope);
  for (const result of results) {
    if (!result.worktreePath) continue;
    const decision = await verifyMutation(ctx.ports, {
      run, graph: ctx.state.graph, kind: "merge_worktrees", nodeId: node.id, allowedScope,
      justifications: [`fanout ${node.id} item ${result.itemKey}`], base: "run_base",
      checkoutLockToken: ctx.checkoutLockToken,
    });
    if (!decision.allowed) {
      return failure(`mutation_blocked: ${decision.code}`, { message: decision.message });
    }
    if (node.preMergeGuard?.antiGoodhart) {
      const guard = await ctx.ports.host.evaluateAntiGoodhart({
        repoPath: result.worktreePath, base: "run_base",
        scopeGlobs: [...allowedScope], justifications: [`fanout ${node.id} item ${result.itemKey}`],
      });
      if (!guard.ok) return failure("pre_merge_guard_failed", guard.violations);
    }
    const strategy = node.mergeConflictStrategy ?? "fail_fast";
    const request = {
      repoPath: run.environmentPath, worktreePath: result.worktreePath,
      selectionKey: result.itemKey, strategy, message: `${node.label}: ${result.itemKey}`,
    };
    let merged = await ctx.ports.host.mergeWorktree(request);
    if (!merged.merged && strategy === "reverse_merge_self_heal") {
      await ctx.ports.host.prepareAndReverseMerge({
        repoPath: run.environmentPath, worktreePath: result.worktreePath, targetBranch: run.baseBranch,
      });
      merged = await ctx.ports.host.mergeWorktree({
        ...request, message: `${request.message} (self-healed)`,
      });
    }
    if (!merged.merged) return failure("merge_conflict", { conflicts: merged.conflicts });
    await markWorktrees(ctx, [result.itemKey], "merged", merged.headSha);
  }
  return null;
}

function parseSeatVerdict(raw: string): ReviewVerdictOutput | null {
  let value: unknown = raw;
  try { value = JSON.parse(raw); } catch { value = raw; }
  const parsed = ReviewVerdictOutputSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function findingLedger(state: RunState): FindingState[] {
  return state.artifacts
    .filter((artifact) => artifact.kind === "finding")
    .map((artifact) => parseFindingState(artifact.payload))
    .filter((finding): finding is FindingState => finding !== null);
}

/** Multiple blind seats reduce together so a lone `pass` cannot end a panel. */
function reduceSeatVerdicts(
  ctx: ExecutorContext, node: FanoutNodeSpec, results: readonly SeatResult[],
): { output: unknown; artifacts: readonly WorkflowArtifactRecord[] } | null {
  if (node.commitReducer !== "review_verdict") return null;
  const seats = [];
  for (const result of results) {
    const verdict = parseSeatVerdict(result.output);
    if (verdict) seats.push({ seatKey: result.itemKey, verdict });
  }
  if (seats.length === 0) return null;
  const reduced = reduceReviewVerdict({
    existing: findingLedger(ctx.state), verdicts: seats, now: ctx.ports.clock.nowMs(),
  });
  const artifacts = reduced.upserts.map((finding) =>
    artifactFor({
      runId: ctx.state.run.id, nodeExecId: ctx.exec.id, kind: "finding",
      artifactKey: finding.findingKey, status: finding.status, payload: finding,
      nowMs: ctx.ports.clock.nowMs(),
    }));
  return {
    output: {
      seatCount: seats.length, effectivePassed: reduced.effectivePassed,
      openBlocking: reduced.openBlocking, findings: reduced.upserts,
      rejectedClosures: reduced.rejectedClosures,
    },
    artifacts,
  };
}

/** A seat item carries its parsed output fields so probes read them directly. */
function seatItem(result: SeatResult): Record<string, unknown> {
  let parsed: unknown = result.output;
  try { parsed = JSON.parse(result.output); } catch { parsed = result.output; }
  const base: Record<string, unknown> = {
    itemKey: result.itemKey, status: result.status,
    worktreePath: result.worktreePath, output: parsed,
  };
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? { ...base, ...(parsed as Record<string, unknown>) }
    : base;
}

export async function executeFanout(ctx: ExecutorContext): Promise<ExecutorOutcome> {
  const node = ctx.node as FanoutNodeSpec;
  const entries = resolveItems(ctx.state, node);
  if (!entries) return failure("fanout_items_unresolved");

  const plans: SeatPlan[] = [];
  for (const [index, entry] of entries.entries()) {
    const scope = seatScopes(node, entry, index);
    if (scope === null) return failure(`fanout_scope_missing: ${index}`);
    plans.push({ itemKey: itemKeyOf(entry, index), entry, index, scope });
  }

  // Seats are chosen one at a time before any batch runs: sibling
  // heterogeneity is a property of seat order, not of batch scheduling luck.
  const usedVendors: string[] = [];
  const usedQuotaPools: string[] = [];
  const selections: ({ readonly ok: true; readonly value: ModelSelectionSuccess } | { readonly ok: false; readonly error: string })[] = [];
  for (let index = 0; index < plans.length; index += 1) {
    const seat = await selectSeat({
      ports: ctx.ports, state: ctx.state, profileId: node.child.profile,
      heterogeneity: node.child.heterogeneity, usedVendors: [...usedVendors],
      usedQuotaPools: [...usedQuotaPools], excludeVendorOf: node.child.heterogeneity?.excludeVendorOf ?? [],
    });
    selections.push(seat);
    if (seat.ok) {
      if (!usedVendors.includes(seat.value.vendorFamily)) usedVendors.push(seat.value.vendorFamily);
      if (seat.value.quotaPoolKey && !usedQuotaPools.includes(seat.value.quotaPoolKey)) {
        usedQuotaPools.push(seat.value.quotaPoolKey);
      }
    }
  }

  const results: SeatResult[] = [];
  for (const batch of chunk(plans, Math.max(1, node.maxConcurrency))) {
    const settled = await Promise.all(batch.map((plan) =>
      runSeat(ctx, node, plan, selections[plan.index] ?? { ok: false, error: "seat_unselected" })));
    results.push(...settled);
  }

  const passedCount = results.filter((result) => result.status === "passed").length;
  const required = node.joinPolicy === "quorum" ? (node.quorumCount ?? results.length) : results.length;
  if (passedCount < required) return failure("fanout_join_failed", { passedCount, required, items: results });

  const frontier = await verifyFrontier(ctx, node, plans, results);
  if (frontier) return failure(frontier);
  const mergeOutcome = await mergeSeats(ctx, node, plans, results);
  if (mergeOutcome) return mergeOutcome;
  if (node.joinPolicy === "keep_worktrees") {
    await markWorktrees(ctx, results.map((result) => result.itemKey), "kept", null);
  }

  const reduced = reduceSeatVerdicts(ctx, node, results);
  return pass(
    reduced ? reduced.output : {
      items: results.map(seatItem),
      itemCount: results.length, passedCount,
    },
    reduced ? { artifacts: reduced.artifacts } : {},
  );
}
