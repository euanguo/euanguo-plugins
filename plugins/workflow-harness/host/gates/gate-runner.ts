import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { canonicalJsonStringify } from "../../lib/canonical-json.ts";
import type {
  CheckLedgerEntry,
  GateTier,
  TreeFingerprint,
} from "../../lib/domain-types.ts";
import { captureWorkspaceFingerprint } from "../git/fingerprint.ts";
import { sha256Hex } from "../support/hash.ts";
import { assertManagedWorktreePath } from "../worktree/paths.ts";
import { appendBounded, runShellCommand } from "./shell-run.ts";

/**
 * Host-owned gate execution.
 *
 * A gate is only evidence when the host ran it: the command set is hashed, the
 * tree it ran on is fingerprinted, and "no commands configured" is reported as
 * unconfigured — never as a pass. Detection suggests commands from repository
 * metadata; it never invents a green result.
 */

const MAX_DETECTED_GATES = 16;
const MAX_OUTPUT_TAIL = 200_000;
const DEFAULT_PROBE_TIMEOUT_SEC = 120;
const MAX_PROBE_TIMEOUT_SEC = 3_600;

export interface DetectedGate {
  readonly tier: GateTier;
  readonly commands: string[];
  readonly source: string;
}

export interface DetectedGates {
  readonly gates: DetectedGate[];
}

function readSmallFile(absPath: string, maxBytes = 512 * 1024): string | null {
  try {
    const stats = statSync(absPath);
    if (!stats.isFile() || stats.size > maxBytes) return null;
    return readFileSync(absPath, "utf8");
  } catch {
    return null;
  }
}

function detectPackageManager(repoPath: string): string {
  if (existsSync(path.join(repoPath, "pnpm-lock.yaml"))) return "pnpm run";
  if (existsSync(path.join(repoPath, "yarn.lock"))) return "yarn";
  if (
    existsSync(path.join(repoPath, "bun.lock")) ||
    existsSync(path.join(repoPath, "bun.lockb"))
  ) {
    return "bun run";
  }
  return "npm run";
}

function detectNodeGates(repoPath: string): DetectedGate[] {
  const raw = readSmallFile(path.join(repoPath, "package.json"));
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null) return [];
  const scripts = Reflect.get(parsed as Record<string, unknown>, "scripts");
  if (typeof scripts !== "object" || scripts === null) return [];
  const scriptRecord = scripts as Record<string, unknown>;

  const runner = detectPackageManager(repoPath);
  const hasScript = (name: string): boolean => {
    const value = scriptRecord[name];
    return typeof value === "string" && value.trim().length > 0;
  };
  const commandFor = (name: string): string =>
    name === "test" && runner === "npm run" ? "npm test" : `${runner} ${name}`;

  const gates: DetectedGate[] = [];
  const fast = ["typecheck", "type-check", "lint", "test:unit"].filter(hasScript);
  if (fast.length > 0) {
    gates.push({
      tier: "fast",
      commands: fast.map(commandFor),
      source: "package.json",
    });
  }
  const milestone = ["check", "build", "test:e2e", "test:integration"].filter(
    hasScript,
  );
  if (milestone.length > 0) {
    gates.push({
      tier: "milestone",
      commands: milestone.map(commandFor),
      source: "package.json",
    });
  } else if (hasScript("test")) {
    gates.push({
      tier: "milestone",
      commands: [commandFor("test")],
      source: "package.json",
    });
  }
  return gates;
}

function detectMakeGates(repoPath: string): DetectedGate[] {
  const makefile = readSmallFile(path.join(repoPath, "Makefile"));
  if (makefile === null) return [];
  const targets = new Set(
    makefile
      .split(/\r?\n/u)
      .map((line) => /^([A-Za-z0-9_.-]+)\s*:(?!=)/u.exec(line)?.[1])
      .filter((target): target is string => target !== undefined),
  );
  const fast = ["lint", "check", "typecheck"].filter((name) => targets.has(name));
  const milestone = ["test", "build", "e2e"].filter((name) => targets.has(name));
  const gates: DetectedGate[] = [];
  if (fast.length > 0) {
    gates.push({
      tier: "fast",
      commands: fast.map((name) => `make ${name}`),
      source: "Makefile",
    });
  }
  if (milestone.length > 0) {
    gates.push({
      tier: "milestone",
      commands: milestone.map((name) => `make ${name}`),
      source: "Makefile",
    });
  }
  return gates;
}

function detectCargoGates(repoPath: string): DetectedGate[] {
  if (!existsSync(path.join(repoPath, "Cargo.toml"))) return [];
  return [
    { tier: "fast", commands: ["cargo check"], source: "Cargo.toml" },
    { tier: "milestone", commands: ["cargo test"], source: "Cargo.toml" },
  ];
}

function detectPythonGates(repoPath: string): DetectedGate[] {
  const pyproject = readSmallFile(path.join(repoPath, "pyproject.toml"));
  if (pyproject === null) return [];
  const gates: DetectedGate[] = [];
  if (pyproject.includes("ruff")) {
    gates.push({ tier: "fast", commands: ["ruff check ."], source: "pyproject.toml" });
  }
  if (pyproject.includes("pytest")) {
    gates.push({ tier: "milestone", commands: ["pytest"], source: "pyproject.toml" });
  }
  return gates;
}

export function detectProjectGates(input: {
  readonly repoPath: string;
}): DetectedGates {
  if (!existsSync(input.repoPath)) return { gates: [] };
  const detected = [
    ...detectNodeGates(input.repoPath),
    ...detectMakeGates(input.repoPath),
    ...detectCargoGates(input.repoPath),
    ...detectPythonGates(input.repoPath),
  ];

  const seen = new Set<string>();
  const gates: DetectedGate[] = [];
  for (const gate of detected) {
    const commands = gate.commands
      .map((command) => command.trim())
      .filter((command) => command.length > 0)
      .slice(0, 32);
    if (commands.length === 0) continue;
    const key = `${gate.tier}:${commands.join("&&")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    gates.push({ tier: gate.tier, commands, source: gate.source });
    if (gates.length >= MAX_DETECTED_GATES) break;
  }
  return { gates };
}

export function commandSetHash(commands: readonly string[]): string {
  return sha256Hex(canonicalJsonStringify(commands.map((item) => item.trim())));
}

export interface GateCommandResult {
  readonly index: number;
  readonly command: string;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly timedOut: boolean;
  readonly outputDigest: string;
  readonly outputTail: string;
}

export interface ProjectGateOutcome {
  readonly passed: boolean;
  readonly executedCount: number;
  readonly unconfigured: boolean;
  readonly commandSetHash: string;
  readonly results: GateCommandResult[];
  readonly outputTail: string;
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly startedAt: number;
  readonly durationMs: number;
}

export interface ExecuteProjectGatesInput {
  readonly repoPath: string;
  readonly runId: string;
  readonly nodeExecId: string;
  readonly tier: GateTier;
  readonly commands: readonly string[];
  readonly timeoutSec: number;
  readonly workspaceMode?: "worktree" | "shared_checkout" | "scoped_inplace" | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly onCommand?: (event: {
    readonly index: number;
    readonly count: number;
    readonly command: string;
    readonly exitCode: number;
  }) => void;
}

/** 0 commands is an unconfigured gate: it blocks, it never passes. */
export async function executeProjectGates(
  input: ExecuteProjectGatesInput,
): Promise<ProjectGateOutcome> {
  const commands = input.commands
    .map((command) => command.trim())
    .filter((command) => command.length > 0);
  const startedAt = Date.now();
  const setHash = commandSetHash(commands);

  if (commands.length === 0) {
    return {
      passed: false,
      executedCount: 0,
      unconfigured: true,
      commandSetHash: setHash,
      results: [],
      outputTail: "",
      exitCode: 1,
      timedOut: false,
      startedAt,
      durationMs: 0,
    };
  }

  const results: GateCommandResult[] = [];
  let previousOutput = "";
  let outputTail = "";
  for (const [index, command] of commands.entries()) {
    const result = await runShellCommand({
      command,
      cwd: input.repoPath,
      timeoutMs: Math.max(1, input.timeoutSec) * 1000,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
      onOutput: (tail) => {
        outputTail = appendBounded(previousOutput, tail, MAX_OUTPUT_TAIL);
      },
    });
    const entry: GateCommandResult = {
      index,
      command,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      timedOut: result.timedOut,
      outputDigest: result.outputDigest,
      outputTail: result.outputTail,
    };
    results.push(entry);
    previousOutput = appendBounded(
      previousOutput,
      `\n$ ${command}\n${result.outputTail}\n`,
      MAX_OUTPUT_TAIL,
    );
    outputTail = previousOutput;
    input.onCommand?.({
      index,
      count: commands.length,
      command,
      exitCode: result.exitCode,
    });
    if (result.aborted) break;
  }

  const failed = results.find(
    (result) => result.exitCode !== 0 || result.timedOut,
  );
  const timedOut = results.some((result) => result.timedOut);
  return {
    passed: results.length === commands.length && failed === undefined,
    executedCount: results.length,
    unconfigured: false,
    commandSetHash: setHash,
    results,
    outputTail: outputTail.trim(),
    exitCode: failed === undefined ? 0 : failed.timedOut ? 124 : failed.exitCode,
    timedOut,
    startedAt,
    durationMs: Math.max(0, Date.now() - startedAt),
  };
}

export interface ProjectGateLedgerInput {
  readonly tier: GateTier;
  readonly commands: readonly string[];
  readonly repoPath: string;
  readonly workspaceMode?: "worktree" | "shared_checkout" | "scoped_inplace" | undefined;
}

/**
 * Turn an executed command set into the ledger entry the MutationGate checks.
 * An unconfigured outcome has no ledger: refusing to mint one is the point.
 */
export function toCheckLedgerEntry(
  outcome: ProjectGateOutcome,
  input: ProjectGateLedgerInput,
  treeFingerprint: TreeFingerprint,
): CheckLedgerEntry {
  if (outcome.unconfigured) {
    throw new Error(
      "UNCONFIGURED_GATE: no gate command ran, so no check ledger can be issued",
    );
  }
  return {
    checkKey: `${input.tier}.${outcome.commandSetHash.slice(0, 16)}`,
    kind: input.tier,
    command: input.commands.join(" && ").slice(0, 1000),
    commandSetHash: outcome.commandSetHash,
    treeFingerprint,
    exitCode: outcome.exitCode,
    durationMs: outcome.durationMs,
    timedOut: outcome.timedOut,
    outputDigest: sha256Hex(outcome.outputTail),
    executedAt: outcome.startedAt,
  };
}

export interface ProbeOutcome {
  readonly probeKey: string;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly timedOut: boolean;
  readonly outputDigest: string;
  readonly outputTail: string;
  readonly error?: string;
}

/**
 * Re-run reproduction commands inside a harness-managed worktree. When the
 * caller supplies a worktree path it must live under the plugin worktree root;
 * a probe never executes in an unvalidated directory.
 */
export async function executeReadOnlyProbes(
  input: {
    readonly repoPath: string;
    readonly worktreePath?: string | undefined;
    readonly probes: readonly {
      readonly probeKey: string;
      readonly command: string;
      readonly timeoutSec?: number | undefined;
    }[];
    readonly hostDataDir: string;
    readonly signal?: AbortSignal | undefined;
  },
): Promise<{ probes: ProbeOutcome[] }> {
  if (input.worktreePath === undefined) {
    throw new Error(
      "PROBE_WORKTREE_REQUIRED: read-only probes may only run inside an isolated managed worktree",
    );
  }
  const cwd = assertManagedWorktreePath(input.hostDataDir, input.worktreePath);
  if (!existsSync(cwd)) {
    throw new Error(`PROBE_CWD_MISSING: ${cwd}`);
  }

  const results: ProbeOutcome[] = [];
  for (const probe of input.probes) {
    const timeoutSec = Math.min(
      MAX_PROBE_TIMEOUT_SEC,
      Math.max(1, probe.timeoutSec ?? DEFAULT_PROBE_TIMEOUT_SEC),
    );
    const before = await captureWorkspaceFingerprint({
      repoPath: cwd,
      workspaceMode: "worktree",
    });
    const result = await runShellCommand({
      command: probe.command,
      cwd,
      timeoutMs: timeoutSec * 1000,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    const after = await captureWorkspaceFingerprint({
      repoPath: cwd,
      workspaceMode: "worktree",
    });
    const mutated =
      before.statusDigest !== after.statusDigest ||
      before.ignoredDigest !== after.ignoredDigest ||
      before.untrackedDigest !== after.untrackedDigest ||
      before.gitMetaDigest !== after.gitMetaDigest ||
      before.externalSpecDigest !== after.externalSpecDigest ||
      before.entryCount !== after.entryCount;
    results.push({
      probeKey: probe.probeKey,
      exitCode: mutated && result.exitCode === 0 ? 1 : result.exitCode,
      durationMs: result.durationMs,
      timedOut: result.timedOut,
      outputDigest: result.outputDigest,
      outputTail: result.outputTail,
      ...(mutated ? { error: "probe_mutated_worktree" } : {}),
    });
    if (result.aborted) break;
  }
  return { probes: results };
}

/** Capture the tree fingerprint a gate ledger must be checked against. */
export async function fingerprintForGate(
  input: ProjectGateLedgerInput,
): Promise<TreeFingerprint> {
  return captureWorkspaceFingerprint({
    repoPath: input.repoPath,
    workspaceMode: input.workspaceMode ?? "worktree",
  });
}
