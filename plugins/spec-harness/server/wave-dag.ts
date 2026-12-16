import { z } from "zod";
import {
  type DifficultyTier,
  type EphemeralRunProfileInput,
  type ParallelIsolationMode,
  type PlanPreflightInput,
  type Track,
  type WaveExecutionMode,
  type WaveRecord,
  type WaveWorkerTier,
  ephemeralRunProfileInputSchema,
  parallelIsolationModeSchema,
  planPreflightInputSchema,
  waveExecutionModeSchema,
  waveWorkerTierSchema,
} from "../lib/schemas.ts";
export {
  ephemeralRunProfileInputSchema,
  planPreflightInputSchema,
  type EphemeralRunProfileInput,
  type PlanPreflightInput,
};

export const MAX_WAVE_CONCURRENCY = 4;
export const MAX_WAVES_PER_PLAN = 12;

export const plannedWaveInputSchema = z.object({
  waveKey: z
    .string()
    .trim()
    .min(1)
    .max(48)
    .regex(/^[a-zA-Z0-9_-]+$/, "waveKey must contain only letters, digits, '-' or '_'")
    .describe(
      "Unique short ID for this wave (e.g. 'w1', 'w1a', 'w1b', 'w2'). Each wave object spawns ONE fresh worker thread (parallel_slices siblings run concurrently either in-place in the shared workspace or in isolated Git worktrees according to parallelIsolation/isolationHint; serial/exclusive_singleton waves run sequentially on the integration checkout).",
    ),
  title: z
    .string()
    .trim()
    .min(2)
    .max(160)
    .describe("Concise imperative title summarizing what this single wave delivers."),
  dependsOn: z
    .array(z.string().trim().min(1))
    .default([])
    .describe(
      "Array of earlier waveKey IDs that MUST complete before this wave starts (acyclic; empty [] for root/frontier waves).",
    ),
  executionMode: waveExecutionModeSchema
    .default("serial")
    .describe(
      "'serial' (default, runs sequentially on integration checkout), 'parallel_slices' (runs concurrently with sibling parallel_slices waves — either in-place in the shared workspace with disjoint allowedScope or in isolated Git worktrees depending on isolationHint/project policy), or 'exclusive_singleton' (exclusive lock for DB migrations, E2E browsers, or fixed-port harnesses).",
    ),
  isolationHint: parallelIsolationModeSchema
    .optional()
    .describe(
      "Optional parallel isolation preference for parallel_slices waves: 'in_place' (zero-worktree concurrent edits in shared directory, scoped unit tests only, 1x Host Fast Gate at frontier barrier — preferred for monorepos/heavy deps/post-serial layers), 'worktree' (isolated Git worktree per slice for independent repo-wide builds), or 'auto' (default).",
    ),
  maxConcurrency: z
    .number()
    .int()
    .min(1)
    .max(MAX_WAVE_CONCURRENCY)
    .default(1)
    .describe(
      "Concurrency budget hint for this wave's frontier layer (1-4; default 1). Does NOT split one wave into multiple threads — emit separate sibling wave objects to run slices in parallel.",
    ),
  taskItems: z
    .array(z.string().trim().min(1))
    .default([])
    .describe("Concrete tasks from tasks.md assigned to this wave."),
  allowedScope: z
    .array(z.string().trim().min(1))
    .default([])
    .describe(
      "Repo-relative file paths or globs this wave is allowed to edit (enforced by Host Diff Guard). REQUIRED and MUST be strictly non-overlapping across concurrent parallel_slices siblings.",
    ),
  exemplars: z
    .array(z.string().trim().min(1))
    .default([])
    .describe("2-3 relevant repo exemplar paths/patterns this slice should follow."),
  negativeCases: z
    .array(z.string().trim().min(1))
    .default([])
    .describe("Slice-specific boundary, error, and negative test cases the worker must verify."),
  verifyCommands: z
    .array(z.string().trim().min(1))
    .default([])
    .describe("Fast, isolation-safe shell commands to verify this wave locally."),
  workerTier: waveWorkerTierSchema
    .optional()
    .describe(
      "Optional per-wave model tier routed strictly by task shape (never risk alone): 'standard' (default, exemplar-following slices) or 'strong' (cross-module contracts, async locks, subtle invariants; resolves worker_strong -> remediation -> worker and auto de-escalates on next slice).",
    ),
  shapeReason: z
    .string()
    .trim()
    .max(240)
    .optional()
    .describe(
      "Optional short rationale explaining why this wave's task shape warrants 'strong' vs 'standard' (e.g. 'async lock race across shared state' or 'CRUD slice mirroring exemplar').",
    ),
});
export type PlannedWaveInput = z.infer<typeof plannedWaveInputSchema>;

export const structuredPlanSubmissionSchema = z.object({
  summary: z.string().trim().min(5).max(2000),
  waves: z.array(plannedWaveInputSchema).min(1).max(MAX_WAVES_PER_PLAN),
  preflight: planPreflightInputSchema.optional(),
  ephemeralProfile: ephemeralRunProfileInputSchema.optional(),
});
export type StructuredPlanSubmission = z.infer<typeof structuredPlanSubmissionSchema>;

export interface ScopeOverlapIssue {
  readonly waveA: string;
  readonly waveB: string;
  readonly scopeA: string;
  readonly scopeB: string;
}

export interface ValidatedWaveDag {
  readonly ok: boolean;
  readonly errors: string[];
  readonly warnings: string[];
  readonly orderedWaves: PlannedWaveInput[];
  readonly layers: string[][];
  readonly scopeOverlaps: ScopeOverlapIssue[];
}

function normalizeScopePrefix(glob: string): string {
  const cleaned = glob.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const wildcardIdx = cleaned.search(/[*?[{]/);
  const raw = wildcardIdx >= 0 ? cleaned.slice(0, wildcardIdx) : cleaned;
  return raw.replace(/\/+$/, "");
}

/**
 * Conservative static overlap check between two file/glob scopes.
 * Used to prevent concurrent parallel waves from editing overlapping paths.
 */
export function scopesPotentiallyOverlap(scopeA: string, scopeB: string): boolean {
  const a = scopeA.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const b = scopeB.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!a || !b) return false;
  if (a === b || a === "*" || a === "**" || a === "**/*" || b === "*" || b === "**" || b === "**/*") {
    return true;
  }
  const prefixA = normalizeScopePrefix(a);
  const prefixB = normalizeScopePrefix(b);
  if (!prefixA || !prefixB) return true;
  if (prefixA === prefixB) return true;
  if (prefixA.startsWith(`${prefixB}/`) || prefixB.startsWith(`${prefixA}/`)) {
    return true;
  }
  return false;
}

function isReachable(
  from: string,
  target: string,
  adjacency: ReadonlyMap<string, readonly string[]>,
): boolean {
  const visited = new Set<string>();
  const stack = [...(adjacency.get(from) ?? [])];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || visited.has(cur)) continue;
    if (cur === target) return true;
    visited.add(cur);
    for (const next of adjacency.get(cur) ?? []) {
      stack.push(next);
    }
  }
  return false;
}

/**
 * Validates and topologically orders a Wave DAG submission.
 *
 * Enforced invariants:
 * - 1..12 waves, unique waveKey values
 * - Every dependsOn edge references a declared waveKey (no self-loops, no dangling refs)
 * - Strictly acyclic (Kahn topological sort + frontier layer assignment)
 * - maxConcurrency clamped to <= 4 (serial/exclusive_singleton coerced to 1)
 * - Sibling waves with no dependency order where BOTH declare parallel_slices must have
 *   disjoint allowedScope entries (and non-empty allowedScope) to prevent blind merge collisions.
 */
export function validateWaveDag(rawWaves: readonly PlannedWaveInput[]): ValidatedWaveDag {
  const errors: string[] = [];
  const warnings: string[] = [];
  const scopeOverlaps: ScopeOverlapIssue[] = [];

  if (rawWaves.length === 0) {
    return {
      ok: false,
      errors: ["Plan must contain at least 1 wave."],
      warnings: [],
      orderedWaves: [],
      layers: [],
      scopeOverlaps: [],
    };
  }
  if (rawWaves.length > MAX_WAVES_PER_PLAN) {
    errors.push(`Plan exceeds maximum allowed waves (${rawWaves.length} > ${MAX_WAVES_PER_PLAN}).`);
  }

  const normalized: PlannedWaveInput[] = rawWaves.map((w) => {
    const mode: WaveExecutionMode = w.executionMode ?? "serial";
    const maxConcurrency =
      mode === "parallel_slices"
        ? Math.max(1, Math.min(MAX_WAVE_CONCURRENCY, w.maxConcurrency ?? 2))
        : 1;
    return {
      ...w,
      executionMode: mode,
      maxConcurrency,
      dependsOn: Array.from(new Set(w.dependsOn.map((d) => d.trim()).filter(Boolean))),
      taskItems: w.taskItems.map((t) => t.trim()).filter(Boolean),
      allowedScope: w.allowedScope.map((s) => s.trim()).filter(Boolean),
      exemplars: w.exemplars.map((e) => e.trim()).filter(Boolean),
      negativeCases: w.negativeCases.map((n) => n.trim()).filter(Boolean),
      verifyCommands: w.verifyCommands.map((c) => c.trim()).filter(Boolean),
    };
  });

  const byKey = new Map<string, PlannedWaveInput>();
  for (const w of normalized) {
    if (!/^[a-zA-Z0-9_-]{1,48}$/.test(w.waveKey)) {
      errors.push(
        `Invalid waveKey "${w.waveKey}": must be 1–48 characters of letters, digits, '-' or '_'.`,
      );
      continue;
    }
    if (byKey.has(w.waveKey)) {
      errors.push(`Duplicate waveKey "${w.waveKey}".`);
    } else {
      byKey.set(w.waveKey, w);
    }
  }

  // Build DAG edges: dep -> wave
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const w of normalized) {
    inDegree.set(w.waveKey, 0);
    dependents.set(w.waveKey, []);
  }

  for (const w of normalized) {
    for (const dep of w.dependsOn) {
      if (dep === w.waveKey) {
        errors.push(`Wave "${w.waveKey}" cannot depend on itself.`);
        continue;
      }
      if (!byKey.has(dep)) {
        errors.push(`Wave "${w.waveKey}" references unknown dependency "${dep}".`);
        continue;
      }
      dependents.get(dep)?.push(w.waveKey);
      inDegree.set(w.waveKey, (inDegree.get(w.waveKey) ?? 0) + 1);
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      errors,
      warnings,
      orderedWaves: [],
      layers: [],
      scopeOverlaps,
    };
  }

  // Kahn's algorithm grouped by frontier layer for deterministic topological ordering
  const layers: string[][] = [];
  const orderedWaves: PlannedWaveInput[] = [];
  const originalOrder = new Map(normalized.map((w, idx) => [w.waveKey, idx]));
  let frontier = normalized
    .filter((w) => (inDegree.get(w.waveKey) ?? 0) === 0)
    .map((w) => w.waveKey);

  while (frontier.length > 0) {
    frontier.sort((a, b) => (originalOrder.get(a) ?? 0) - (originalOrder.get(b) ?? 0));
    layers.push([...frontier]);
    const nextFrontier: string[] = [];
    for (const key of frontier) {
      const wave = byKey.get(key);
      if (wave) orderedWaves.push(wave);
      for (const child of dependents.get(key) ?? []) {
        const nextDeg = (inDegree.get(child) ?? 0) - 1;
        inDegree.set(child, nextDeg);
        if (nextDeg === 0) {
          nextFrontier.push(child);
        }
      }
    }
    frontier = nextFrontier;
  }

  if (orderedWaves.length !== normalized.length) {
    const cycleKeys = normalized
      .filter((w) => !orderedWaves.some((o) => o.waveKey === w.waveKey))
      .map((w) => w.waveKey);
    errors.push(`Cyclic dependency detected among waves: ${cycleKeys.join(", ")}.`);
    return {
      ok: false,
      errors,
      warnings,
      orderedWaves: [],
      layers: [],
      scopeOverlaps,
    };
  }

  // Check pairwise concurrent parallel_slices waves for overlapping allowedScope.
  for (let i = 0; i < orderedWaves.length; i += 1) {
    const a = orderedWaves[i];
    if (!a) continue;
    for (let j = i + 1; j < orderedWaves.length; j += 1) {
      const b = orderedWaves[j];
      if (!b) continue;
      if (a.executionMode !== "parallel_slices" || b.executionMode !== "parallel_slices") {
        continue;
      }
      const ordered =
        isReachable(a.waveKey, b.waveKey, dependents) ||
        isReachable(b.waveKey, a.waveKey, dependents);
      if (ordered) continue;

      if (a.allowedScope.length === 0 || b.allowedScope.length === 0) {
        errors.push(
          `Concurrent parallel_slices waves "${a.waveKey}" and "${b.waveKey}" must declare non-empty disjoint allowedScope paths (or add a dependsOn edge).`,
        );
        continue;
      }
      for (const sa of a.allowedScope) {
        for (const sb of b.allowedScope) {
          if (scopesPotentiallyOverlap(sa, sb)) {
            scopeOverlaps.push({
              waveA: a.waveKey,
              waveB: b.waveKey,
              scopeA: sa,
              scopeB: sb,
            });
          }
        }
      }
    }
  }

  if (scopeOverlaps.length > 0) {
    const summary = scopeOverlaps
      .slice(0, 4)
      .map((o) => `${o.waveA}(${o.scopeA}) <-> ${o.waveB}(${o.scopeB})`)
      .join("; ");
    errors.push(
      `Concurrent parallel_slices waves have overlapping allowedScope: ${summary}. Narrow allowedScope or declare an explicit dependsOn edge.`,
    );
  }

  for (const w of orderedWaves) {
    if (w.taskItems.length === 0) {
      warnings.push(`Wave "${w.waveKey}" has no explicit taskItems listed.`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    orderedWaves,
    layers,
    scopeOverlaps,
  };
}

/**
 * Fail-Closed fallback parser when a plan thread returns a JSON plan block instead of
 * calling spec_harness_submit_plan directly.
 */
export function parsePlanSubmissionText(
  text: string | null | undefined,
): StructuredPlanSubmission | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  const fencedCandidates: string[] = [];
  const fencedRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null = fencedRegex.exec(trimmed);
  while (match !== null) {
    if (match[1]?.trim()) fencedCandidates.push(match[1].trim());
    match = fencedRegex.exec(trimmed);
  }

  const valid: StructuredPlanSubmission[] = [];
  const candidates = fencedCandidates.length > 0 ? fencedCandidates : [trimmed];
  for (const raw of candidates) {
    try {
      const parsed: unknown = JSON.parse(raw);
      const checked = structuredPlanSubmissionSchema.safeParse(parsed);
      if (checked.success) valid.push(checked.data);
    } catch {
      // Try next block
    }
  }
  if (valid.length !== 1) return null;
  return valid[0] ?? null;
}

/**
 * Dynamic 429 concurrency backoff: 4 -> 2 -> 1.
 */
export function stepDownConcurrencyOn429(current: number): number {
  if (current > 2) return 2;
  return 1;
}

export interface WaveFrontierResult {
  readonly runningWaves: WaveRecord[];
  readonly readyToDispatch: WaveRecord[];
  readonly useWorktree: boolean;
  readonly useInPlaceParallel: boolean;
  readonly allPassed: boolean;
  readonly hasFailedWaves: boolean;
}

function wavesHaveScopeOverlap(a: WaveRecord, b: WaveRecord): boolean {
  if (a.allowedScope.length === 0 || b.allowedScope.length === 0) {
    return true;
  }
  for (const sa of a.allowedScope) {
    for (const sb of b.allowedScope) {
      if (scopesPotentiallyOverlap(sa, sb)) return true;
    }
  }
  return false;
}

/**
 * Computes the next set of waves eligible to dispatch under Dynamic Frontier DAG rules:
 * - Never runs anything concurrently with a running `serial` or `exclusive_singleton` wave.
 * - Unlocks pending waves as soon as every waveKey in `dependsOn` has `status === "passed"`.
 * - For parallel_slices waves (when enableParallelWorktrees=true): dispatches up to
 *   `min(effectiveConcurrency, MAX_WAVE_CONCURRENCY)` pairwise scope-disjoint slices in
 *   isolated worktrees whenever >= 2 parallel slices can run concurrently (or a sibling is
 *   already running in worktree mode).
 */
export function computeReadyWaveFrontier(params: {
  readonly waves: readonly WaveRecord[];
  readonly effectiveConcurrency: number;
  readonly enableParallelWorktrees: boolean;
  readonly parallelIsolation?: ParallelIsolationMode;
  readonly track?: Track;
  readonly difficultyTier?: DifficultyTier | null;
}): WaveFrontierResult {
  const {
    waves,
    effectiveConcurrency,
    enableParallelWorktrees,
    parallelIsolation = "worktree",
    track,
    difficultyTier = null,
  } = params;
  const runningWaves = waves.filter((w) => w.status === "running");
  const passedKeys = new Set(
    waves
      .filter((w) => w.status === "passed")
      .map((w) => w.waveKey || `w${w.seq}`),
  );
  const allPassed = waves.length > 0 && waves.every((w) => w.status === "passed");
  const hasFailedWaves = waves.some((w) => w.status === "failed");

  if (allPassed) {
    return {
      runningWaves,
      readyToDispatch: [],
      useWorktree: false,
      useInPlaceParallel: false,
      allPassed: true,
      hasFailedWaves,
    };
  }

  const maxConc = Math.max(1, Math.min(MAX_WAVE_CONCURRENCY, Math.floor(effectiveConcurrency)));

  // Active in-place parallel frontier waits for all running siblings to finish at the Frontier Barrier
  // before running 1x integration Fast Gate + Diff Guard and unlocking downstream waves.
  const runningInPlaceParallel = runningWaves.some((w) => w.isolationMode === "in_place");
  if (runningInPlaceParallel) {
    return {
      runningWaves,
      readyToDispatch: [],
      useWorktree: false,
      useInPlaceParallel: true,
      allPassed: false,
      hasFailedWaves,
    };
  }

  // Any running serial/singleton wave or non-worktree exclusive wave holds exclusive integration checkout access.
  const exclusiveRunning = runningWaves.some(
    (w) =>
      w.executionMode !== "parallel_slices" ||
      !w.worktreePath ||
      !enableParallelWorktrees,
  );
  if (exclusiveRunning) {
    return {
      runningWaves,
      readyToDispatch: [],
      useWorktree: false,
      useInPlaceParallel: false,
      allPassed: false,
      hasFailedWaves,
    };
  }

  const pendingReady = waves.filter((w) => {
    if (w.status !== "pending" && w.status !== "rolled_back") return false;
    return w.dependsOn.every((dep) => passedKeys.has(dep));
  });

  if (pendingReady.length === 0) {
    return {
      runningWaves,
      readyToDispatch: [],
      useWorktree: runningWaves.length > 0,
      useInPlaceParallel: false,
      allPassed: false,
      hasFailedWaves,
    };
  }

  // If parallel worktrees are already active, we can only admit additional disjoint parallel_slices waves.
  if (runningWaves.length > 0) {
    const slotsAvailable = Math.max(0, maxConc - runningWaves.length);
    if (slotsAvailable === 0) {
      return {
        runningWaves,
        readyToDispatch: [],
        useWorktree: true,
        useInPlaceParallel: false,
        allPassed: false,
        hasFailedWaves,
      };
    }
    const picked: WaveRecord[] = [];
    for (const candidate of pendingReady) {
      if (picked.length >= slotsAvailable) break;
      if (candidate.executionMode !== "parallel_slices") continue;
      const cap = Math.min(maxConc, candidate.maxConcurrency || maxConc);
      if (runningWaves.length + picked.length >= cap) continue;
      const conflictsRunning = runningWaves.some((r) => wavesHaveScopeOverlap(r, candidate));
      const conflictsPicked = picked.some((p) => wavesHaveScopeOverlap(p, candidate));
      if (conflictsRunning || conflictsPicked) continue;
      picked.push(candidate);
    }
    return {
      runningWaves,
      readyToDispatch: picked,
      useWorktree: true,
      useInPlaceParallel: false,
      allPassed: false,
      hasFailedWaves,
    };
  }

  // Zero waves currently running:
  if (maxConc <= 1) {
    const first = pendingReady[0];
    return {
      runningWaves,
      readyToDispatch: first ? [first] : [],
      useWorktree: Boolean(first?.worktreePath),
      useInPlaceParallel: false,
      allPassed: false,
      hasFailedWaves,
    };
  }

  const canRunInPlace = parallelIsolation === "in_place";
  const canRunWorktree = enableParallelWorktrees && parallelIsolation !== "in_place";

  if (!canRunInPlace && !canRunWorktree) {
    const first = pendingReady[0];
    return {
      runningWaves,
      readyToDispatch: first ? [first] : [],
      useWorktree: Boolean(first?.worktreePath),
      useInPlaceParallel: false,
      allPassed: false,
      hasFailedWaves,
    };
  }

  // Try building a pairwise-disjoint parallel_slices batch
  const parallelCandidates = pendingReady.filter(
    (w) => w.executionMode === "parallel_slices" && w.allowedScope.length > 0,
  );
  if (parallelCandidates.length >= 2) {
    const picked: WaveRecord[] = [];
    for (const candidate of parallelCandidates) {
      if (picked.length >= maxConc) break;
      const conflictsPicked = picked.some((p) => wavesHaveScopeOverlap(p, candidate));
      if (conflictsPicked) continue;
      picked.push(candidate);
    }
    if (picked.length >= 2) {
      const anyHintsWorktree = picked.some((w) => w.isolationHint === "worktree");
      const anyHintsInPlace = picked.some((w) => w.isolationHint === "in_place");
      // P0-R2-1 Fail-Closed isolation policy:
      // - Explicit `parallelIsolation === "in_place"` runs shared-directory in-place parallel.
      // - Under `auto`, default to isolated Git `worktree`s (strict OS per-slice directory
      //   isolation + auto WIP foundation commit & archive squash), and ALWAYS prefer `worktree`
      //   on `strict` track when worktrees are enabled. Use `in_place` under `auto` on
      //   `standard`/`lite` only when Planner explicitly opts in via `isolationHint: "in_place"`
      //   (without any sibling requesting `worktree`) or when `enableParallelWorktrees` is off.
      const requireWorktreeFloor =
        track === "strict" || difficultyTier === "high_risk_arch";
      const chooseInPlace = requireWorktreeFloor && enableParallelWorktrees
        ? false
        : parallelIsolation === "in_place" ||
          (parallelIsolation === "auto" &&
            !anyHintsWorktree &&
            ((track !== "strict" && anyHintsInPlace) || !enableParallelWorktrees));
      if (chooseInPlace) {
        return {
          runningWaves,
          readyToDispatch: picked,
          useWorktree: false,
          useInPlaceParallel: true,
          allPassed: false,
          hasFailedWaves,
        };
      }
      if (enableParallelWorktrees) {
        return {
          runningWaves,
          readyToDispatch: picked,
          useWorktree: true,
          useInPlaceParallel: false,
          allPassed: false,
          hasFailedWaves,
        };
      }
    }
  }

  // Fallback: single wave runs directly in integration checkout unless it already
  // owns a preserved worktree (e.g., retrying a previously failed parallel slice).
  const first = pendingReady[0];
  return {
    runningWaves,
    readyToDispatch: first ? [first] : [],
    useWorktree: Boolean(first?.worktreePath),
    useInPlaceParallel: false,
    allPassed: false,
    hasFailedWaves,
  };
}

/**
 * Pure DAG rewriter for `wave.replan_slice` (2-Strike Diagnostic Replan):
 * - Either revises one target failed/rolled_back/pending wave in-place (preserving waveKey & seq)
 * - Or splits it into 2-3 smaller replacement waves and atomically rewires every downstream
 *   wave's `dependsOn` edge from the old `targetKey` to the terminal replacement waveKey(s).
 * Validates the entire resulting DAG with `validateWaveDag` BEFORE returning.
 */
export function buildReplannedWavePlan(params: {
  readonly existingWaves: readonly WaveRecord[];
  readonly targetWaveId: string;
  readonly revision?: {
    readonly title?: string;
    readonly taskItems?: readonly string[];
    readonly allowedScope?: readonly string[];
    readonly exemplars?: readonly string[];
    readonly negativeCases?: readonly string[];
    readonly verifyCommands?: readonly string[];
    readonly workerTier?: WaveWorkerTier;
    readonly shapeReason?: string | null;
    readonly isolationHint?: ParallelIsolationMode;
  };
  readonly splitIntoWaves?: readonly PlannedWaveInput[];
}): {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly plannedWaves: readonly PlannedWaveInput[];
  readonly replacementKeys: readonly string[];
} {
  const { existingWaves, targetWaveId, revision, splitIntoWaves } = params;
  const target = existingWaves.find((w) => w.id === targetWaveId);
  if (!target) {
    return {
      ok: false,
      errors: [`Wave not found: ${targetWaveId}`],
      plannedWaves: [],
      replacementKeys: [],
    };
  }
  const targetKey = target.waveKey || `w${target.seq}`;

  const toPlanned = (w: WaveRecord): PlannedWaveInput => ({
    waveKey: w.waveKey || `w${w.seq}`,
    title: w.title,
    dependsOn: [...w.dependsOn],
    executionMode: w.executionMode,
    ...(w.isolationHint ? { isolationHint: w.isolationHint } : {}),
    maxConcurrency: w.maxConcurrency,
    taskItems: [...w.taskItems],
    allowedScope: [...w.allowedScope],
    exemplars: [...w.exemplars],
    negativeCases: [...w.negativeCases],
    verifyCommands: [...w.verifyCommands],
    ...(w.workerTier ? { workerTier: w.workerTier } : {}),
    ...(w.shapeReason ? { shapeReason: w.shapeReason } : {}),
  });

  if (splitIntoWaves && splitIntoWaves.length > 0) {
    if (splitIntoWaves.length < 2 || splitIntoWaves.length > 3) {
      return {
        ok: false,
        errors: [
          `splitIntoWaves must provide 2-3 smaller replacement waves (received ${splitIntoWaves.length}).`,
        ],
        plannedWaves: [],
        replacementKeys: [],
      };
    }
    const splitKeys = splitIntoWaves.map((s) => s.waveKey.trim());
    const splitKeySet = new Set(splitKeys);
    const otherKeys = new Set(
      existingWaves.filter((w) => w.id !== target.id).map((w) => w.waveKey || `w${w.seq}`),
    );
    for (const sk of splitKeys) {
      if (otherKeys.has(sk)) {
        return {
          ok: false,
          errors: [`Replacement waveKey "${sk}" collides with an existing wave in this run.`],
          plannedWaves: [],
          replacementKeys: [],
        };
      }
    }

    // Ensure every replacement wave inherits target's original upstream dependencies unless it
    // already depends on another replacement wave inside this split.
    const normalizedSplits: PlannedWaveInput[] = splitIntoWaves.map((s) => {
      const dependsOnInternal = s.dependsOn.some((d) => splitKeySet.has(d));
      const mergedDeps = dependsOnInternal
        ? Array.from(new Set(s.dependsOn))
        : Array.from(new Set([...target.dependsOn, ...s.dependsOn]));
      return {
        ...s,
        dependsOn: mergedDeps,
      };
    });

    // Determine terminal replacement keys (those not depended on by another replacement wave)
    const internalDepended = new Set<string>();
    for (const s of normalizedSplits) {
      for (const d of s.dependsOn) {
        if (splitKeySet.has(d)) internalDepended.add(d);
      }
    }
    const terminalKeys = normalizedSplits
      .map((s) => s.waveKey)
      .filter((k) => !internalDepended.has(k));
    const rewireTargets = terminalKeys.length > 0 ? terminalKeys : splitKeys;

    const combined: PlannedWaveInput[] = [];
    for (const w of existingWaves) {
      if (w.id === target.id) {
        combined.push(...normalizedSplits);
      } else {
        const mapped = toPlanned(w);
        if (mapped.dependsOn.includes(targetKey)) {
          mapped.dependsOn = Array.from(
            new Set(mapped.dependsOn.flatMap((d) => (d === targetKey ? rewireTargets : [d]))),
          );
        }
        combined.push(mapped);
      }
    }

    const validated = validateWaveDag(combined);
    if (!validated.ok) {
      return {
        ok: false,
        errors: validated.errors,
        plannedWaves: [],
        replacementKeys: [],
      };
    }
    return {
      ok: true,
      errors: [],
      plannedWaves: validated.orderedWaves,
      replacementKeys: splitKeys,
    };
  }

  // In-place revision of the target wave
  const revisedList = existingWaves.map((w) => {
    const base = toPlanned(w);
    if (w.id !== target.id || !revision) return base;
    return {
      ...base,
      ...(revision.title !== undefined ? { title: revision.title.trim() || base.title } : {}),
      ...(revision.taskItems !== undefined ? { taskItems: [...revision.taskItems] } : {}),
      ...(revision.allowedScope !== undefined ? { allowedScope: [...revision.allowedScope] } : {}),
      ...(revision.exemplars !== undefined ? { exemplars: [...revision.exemplars] } : {}),
      ...(revision.negativeCases !== undefined ? { negativeCases: [...revision.negativeCases] } : {}),
      ...(revision.verifyCommands !== undefined ? { verifyCommands: [...revision.verifyCommands] } : {}),
      ...(revision.workerTier !== undefined ? { workerTier: revision.workerTier } : {}),
      ...(revision.shapeReason !== undefined
        ? { shapeReason: revision.shapeReason ?? undefined }
        : {}),
      ...(revision.isolationHint !== undefined ? { isolationHint: revision.isolationHint } : {}),
    };
  });
  const validated = validateWaveDag(revisedList);
  if (!validated.ok) {
    return {
      ok: false,
      errors: validated.errors,
      plannedWaves: [],
      replacementKeys: [],
    };
  }
  return {
    ok: true,
    errors: [],
    plannedWaves: validated.orderedWaves,
    replacementKeys: [targetKey],
  };
}
