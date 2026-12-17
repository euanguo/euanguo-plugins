import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  type DetectedGateSuggestion,
  type GateCommand,
  type GateCommandResult,
  type GateRunSummary,
  type HoldoutSlot,
  holdoutSlotSchema,
} from "../lib/schemas.ts";
import { captureTreeFingerprint } from "./git-ops.ts";

const MAX_OUTPUT_TAIL_CHARS = 8_000;

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64) || "slot";
}

function getHoldoutDir(hostDataDir: string, projectKey: string): string {
  return path.join(hostDataDir, "spec-harness", "holdouts", sanitizeId(projectKey));
}

export function listHostHoldouts(hostDataDir: string, projectKey: string): HoldoutSlot[] {
  const dir = getHoldoutDir(hostDataDir, projectKey);
  if (!existsSync(dir)) return [];
  const slots: HoldoutSlot[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    try {
      const raw = readFileSync(path.join(dir, name), "utf8");
      const parsed = holdoutSlotSchema.safeParse(JSON.parse(raw));
      if (parsed.success) slots.push(parsed.data);
    } catch {
      // Skip malformed entry
    }
  }
  slots.sort((a, b) => a.name.localeCompare(b.name));
  return slots;
}

export function saveHostHoldout(
  hostDataDir: string,
  projectKey: string,
  slotInput: Omit<HoldoutSlot, "updatedAt">,
): HoldoutSlot {
  const dir = getHoldoutDir(hostDataDir, projectKey);
  mkdirSync(dir, { recursive: true });
  const safeId = sanitizeId(slotInput.id);
  const slot: HoldoutSlot = {
    ...slotInput,
    id: safeId,
    updatedAt: Date.now(),
  };

  if (slot.scriptContent.trim()) {
    const scriptPath = path.join(dir, `${safeId}.sh`);
    writeFileSync(scriptPath, slot.scriptContent, { encoding: "utf8", mode: 0o700 });
  }
  writeFileSync(path.join(dir, `${safeId}.json`), JSON.stringify(slot, null, 2), "utf8");
  return slot;
}

export function deleteHostHoldout(
  hostDataDir: string,
  projectKey: string,
  holdoutId: string,
): boolean {
  const dir = getHoldoutDir(hostDataDir, projectKey);
  const safeId = sanitizeId(holdoutId);
  const jsonPath = path.join(dir, `${safeId}.json`);
  const scriptPath = path.join(dir, `${safeId}.sh`);
  let removed = false;
  if (existsSync(jsonPath)) {
    rmSync(jsonPath, { force: true });
    removed = true;
  }
  if (existsSync(scriptPath)) {
    rmSync(scriptPath, { force: true });
  }
  return removed;
}

export function detectProjectGates(cwd: string): DetectedGateSuggestion[] {
  if (!existsSync(cwd)) return [];
  const suggestions: DetectedGateSuggestion[] = [];
  const seenCommands = new Set<string>();
  const push = (item: DetectedGateSuggestion) => {
    if (seenCommands.has(item.command)) return;
    seenCommands.add(item.command);
    suggestions.push(item);
  };

  // 1. Node / TypeScript package.json scripts
  const pkgPath = path.join(cwd, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        scripts?: Record<string, unknown>;
      };
      const scripts =
        parsed && typeof parsed.scripts === "object" && parsed.scripts !== null
          ? parsed.scripts
          : {};
      const runner = existsSync(path.join(cwd, "pnpm-lock.yaml"))
        ? "pnpm run"
        : existsSync(path.join(cwd, "yarn.lock"))
          ? "yarn"
          : existsSync(path.join(cwd, "bun.lock")) ||
              existsSync(path.join(cwd, "bun.lockb"))
            ? "bun run"
            : "npm run";

      const candidates: Array<{
        readonly keys: readonly string[];
        readonly name: string;
        readonly kind: "fast" | "milestone";
      }> = [
        { keys: ["typecheck", "type-check", "check-types"], name: "Typecheck", kind: "fast" },
        { keys: ["lint", "check:lint"], name: "Lint", kind: "fast" },
        { keys: ["test:unit", "test"], name: "Unit Tests", kind: "fast" },
        { keys: ["check"], name: "Full Check", kind: "milestone" },
        { keys: ["build"], name: "Build", kind: "milestone" },
        { keys: ["test:e2e", "test:integration"], name: "Integration / E2E", kind: "milestone" },
      ];

      for (const spec of candidates) {
        const matchedKey = spec.keys.find(
          (k) => typeof scripts[k] === "string" && scripts[k].trim().length > 0,
        );
        if (!matchedKey) continue;
        const cmd =
          matchedKey === "test" && runner === "npm run"
            ? "npm test"
            : `${runner} ${matchedKey}`;
        push({
          name: spec.name,
          command: cmd,
          kind: spec.kind,
          source: `package.json (${matchedKey})`,
        });
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  // 2. Rust Cargo.toml
  if (existsSync(path.join(cwd, "Cargo.toml"))) {
    push({
      name: "Cargo Check",
      command: "cargo check",
      kind: "fast",
      source: "Cargo.toml",
    });
    push({
      name: "Cargo Test",
      command: "cargo test",
      kind: "milestone",
      source: "Cargo.toml",
    });
  }

  // 3. Go go.mod
  if (existsSync(path.join(cwd, "go.mod"))) {
    push({
      name: "Go Vet",
      command: "go vet ./...",
      kind: "fast",
      source: "go.mod",
    });
    push({
      name: "Go Test",
      command: "go test ./...",
      kind: "milestone",
      source: "go.mod",
    });
  }

  // 4. Python pyproject.toml
  const pyprojectPath = path.join(cwd, "pyproject.toml");
  if (existsSync(pyprojectPath)) {
    try {
      const content = readFileSync(pyprojectPath, "utf8");
      if (content.includes("ruff")) {
        push({
          name: "Ruff Check",
          command: "ruff check .",
          kind: "fast",
          source: "pyproject.toml",
        });
      }
      if (content.includes("pytest")) {
        push({
          name: "Pytest",
          command: "pytest",
          kind: "milestone",
          source: "pyproject.toml",
        });
      }
    } catch {
      // Ignore read failure
    }
  }

  return suggestions;
}

function appendBounded(current: string, chunk: string): string {
  const next = current + chunk;
  if (next.length <= MAX_OUTPUT_TAIL_CHARS) return next;
  return next.slice(next.length - MAX_OUTPUT_TAIL_CHARS);
}

function resolveSafeWorkspaceCwd(baseCwd: string, cwdRelative?: string): string {
  const baseReal = existsSync(baseCwd) ? realpathSync(baseCwd) : path.resolve(baseCwd);
  if (!cwdRelative?.trim()) return baseReal;
  const rel = cwdRelative.trim();
  if (path.isAbsolute(rel)) {
    throw new Error(`Blocked gate cwdRelative "${rel}": absolute paths are forbidden.`);
  }
  const candidate = path.resolve(baseReal, rel);
  const candidateReal = existsSync(candidate) ? realpathSync(candidate) : candidate;
  if (
    candidateReal !== baseReal &&
    !candidateReal.startsWith(`${baseReal}${path.sep}`)
  ) {
    throw new Error(
      `Blocked gate cwdRelative "${rel}": escapes workspace root "${baseReal}".`,
    );
  }
  return candidateReal;
}

function killProcessTree(childPid: number | undefined, signal: NodeJS.Signals): void {
  if (!childPid) return;
  if (process.platform !== "win32") {
    try {
      process.kill(-childPid, signal);
      return;
    } catch {
      // Fall back to direct pid kill
    }
  }
  try {
    process.kill(childPid, signal);
  } catch {
    // Process already exited
  }
}

export async function runShellGateCommand(params: {
  readonly id: string;
  readonly name: string;
  readonly command: string;
  readonly cwd: string;
  readonly timeoutSec: number;
  readonly required: boolean;
  readonly cwdRelative?: string | null;
  readonly extraEnv?: Record<string, string>;
}): Promise<GateCommandResult> {
  const start = Date.now();
  return new Promise<GateCommandResult>((resolve) => {
    const child = spawn(params.command, {
      cwd: params.cwd,
      shell: true,
      detached: process.platform !== "win32",
      env: {
        ...process.env,
        CI: "1",
        SPEC_HARNESS_GATE: "1",
        ...(params.extraEnv ?? {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let outputTail = "";
    let timedOut = false;
    let settled = false;

    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const durationMs = Math.max(0, Date.now() - start);
      resolve({
        id: params.id,
        name: params.name,
        command: params.command,
        cwdRelative: params.cwdRelative ?? null,
        timeoutSec: params.timeoutSec,
        passed: !timedOut && exitCode === 0,
        required: params.required,
        exitCode: timedOut ? 124 : exitCode,
        durationMs,
        timedOut,
        outputTail: outputTail.trim(),
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid, "SIGTERM");
      setTimeout(() => {
        killProcessTree(child.pid, "SIGKILL");
        // Guarantee resolution even if an orphaned descendant kept stdio pipes open.
        setTimeout(() => finish(124), 500).unref();
      }, 2_000).unref();
    }, Math.max(1, params.timeoutSec) * 1000);

    child.stdout?.on("data", (buf: Buffer) => {
      outputTail = appendBounded(outputTail, buf.toString("utf8"));
    });
    child.stderr?.on("data", (buf: Buffer) => {
      outputTail = appendBounded(outputTail, buf.toString("utf8"));
    });

    child.on("error", (err) => {
      outputTail = appendBounded(outputTail, `\n${err.message}`);
      finish(1);
    });
    child.on("close", (code) => {
      finish(code ?? 1);
    });
  });
}

export async function executeHostGates(params: {
  readonly runId: string;
  readonly cwd: string;
  readonly kind: "fast" | "milestone";
  readonly commands: readonly GateCommand[];
  readonly verifyCleanTree?: boolean;
  readonly onProgress?: (progress: {
    readonly gateId: string;
    readonly gateName: string;
    readonly phase: "starting" | "finished";
    readonly passed?: boolean;
    readonly durationMs?: number;
  }) => void;
}): Promise<GateRunSummary> {
  const active = params.commands.filter((c) => c.enabled);
  const beforeFingerprint = params.verifyCleanTree !== false
    ? await captureTreeFingerprint(params.cwd)
    : null;

  // Zero executed checks is never a pass: report explicit unconfigured state.
  if (active.length === 0) {
    const afterFingerprintEmpty = params.verifyCleanTree !== false
      ? await captureTreeFingerprint(params.cwd)
      : null;
    return {
      kind: params.kind,
      passed: false,
      treeTampered: false,
      executedCount: 0,
      unconfigured: true,
      beforeFingerprint,
      afterFingerprint: afterFingerprintEmpty,
      results: [],
      ranAt: Date.now(),
    };
  }

  const results: GateCommandResult[] = [];
  for (const gate of active) {
    params.onProgress?.({
      gateId: gate.id,
      gateName: gate.name,
      phase: "starting",
    });
    let gateCwd: string;
    try {
      gateCwd = resolveSafeWorkspaceCwd(params.cwd, gate.cwdRelative);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const failedRes: GateCommandResult = {
        id: gate.id,
        name: gate.name,
        command: gate.command,
        cwdRelative: gate.cwdRelative ?? null,
        timeoutSec: gate.timeoutSec,
        passed: false,
        required: gate.required,
        exitCode: 1,
        durationMs: 0,
        timedOut: false,
        outputTail: msg,
      };
      results.push(failedRes);
      params.onProgress?.({
        gateId: gate.id,
        gateName: gate.name,
        phase: "finished",
        passed: false,
        durationMs: 0,
      });
      continue;
    }
    const res = await runShellGateCommand({
      id: gate.id,
      name: gate.name,
      command: gate.command,
      cwd: gateCwd,
      timeoutSec: gate.timeoutSec,
      required: gate.required,
      cwdRelative: gate.cwdRelative ?? null,
    });
    results.push(res);
    params.onProgress?.({
      gateId: gate.id,
      gateName: gate.name,
      phase: "finished",
      passed: res.passed,
      durationMs: res.durationMs,
    });
  }

  const afterFingerprint = params.verifyCleanTree !== false
    ? await captureTreeFingerprint(params.cwd)
    : null;

  const treeTampered = Boolean(
    beforeFingerprint &&
      afterFingerprint &&
      beforeFingerprint.isGit &&
      beforeFingerprint.combinedHash !== afterFingerprint.combinedHash,
  );

  const requiredPassed = results.every((r) => !r.required || r.passed);
  return {
    kind: params.kind,
    passed: requiredPassed && !treeTampered,
    treeTampered,
    executedCount: results.length,
    beforeFingerprint,
    afterFingerprint,
    results,
    ranAt: Date.now(),
  };
}

export async function executeHostHoldouts(params: {
  readonly hostDataDir: string;
  readonly runId: string;
  readonly projectKey: string;
  readonly cwd: string;
  readonly onProgress?: (progress: {
    readonly gateId: string;
    readonly gateName: string;
    readonly phase: "starting" | "finished";
    readonly passed?: boolean;
    readonly durationMs?: number;
  }) => void;
}): Promise<GateRunSummary> {
  const slots = listHostHoldouts(params.hostDataDir, params.projectKey).filter(
    (s) => s.enabled,
  );
  const dir = getHoldoutDir(params.hostDataDir, params.projectKey);
  const beforeFingerprint = await captureTreeFingerprint(params.cwd);
  const results: GateCommandResult[] = [];

  if (slots.length === 0) {
    return {
      kind: "holdout",
      passed: false,
      treeTampered: false,
      executedCount: 0,
      unconfigured: true,
      beforeFingerprint,
      afterFingerprint: await captureTreeFingerprint(params.cwd),
      results: [],
      ranAt: Date.now(),
    };
  }

  for (const slot of slots) {
    params.onProgress?.({
      gateId: slot.id,
      gateName: slot.name,
      phase: "starting",
    });
    const scriptPath = path.join(dir, `${slot.id}.sh`);
    // Rely on shell-safe "$HOLDOUT_SCRIPT" env var expansion (works even when hostDataDir contains spaces,
    // e.g. macOS "~/Library/Application Support/..."). Normalize legacy unquoted $HOLDOUT_SCRIPT tokens safely.
    const effectiveCommand = slot.command.replace(
      /(?<!["'])\$HOLDOUT_SCRIPT\b(?!["'])/g,
      '"$HOLDOUT_SCRIPT"',
    );
    const res = await runShellGateCommand({
      id: slot.id,
      name: slot.name,
      command: effectiveCommand,
      cwd: params.cwd,
      timeoutSec: slot.timeoutSec,
      required: true,
      extraEnv: {
        HOLDOUT_DIR: dir,
        HOLDOUT_SCRIPT: scriptPath,
        SPEC_HARNESS_PROJECT_KEY: params.projectKey,
      },
    });
    results.push(res);
    params.onProgress?.({
      gateId: slot.id,
      gateName: slot.name,
      phase: "finished",
      passed: res.passed,
      durationMs: res.durationMs,
    });
  }

  const afterFingerprint = await captureTreeFingerprint(params.cwd);
  const treeTampered = Boolean(
    beforeFingerprint.isGit &&
      beforeFingerprint.combinedHash !== afterFingerprint.combinedHash,
  );
  const allPassed = results.every((r) => r.passed);

  return {
    kind: "holdout",
    passed: allPassed && !treeTampered,
    treeTampered,
    executedCount: results.length,
    beforeFingerprint,
    afterFingerprint,
    results,
    ranAt: Date.now(),
  };
}
