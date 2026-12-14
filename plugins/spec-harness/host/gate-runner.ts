import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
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

function appendBounded(current: string, chunk: string): string {
  const next = current + chunk;
  if (next.length <= MAX_OUTPUT_TAIL_CHARS) return next;
  return next.slice(next.length - MAX_OUTPUT_TAIL_CHARS);
}

export async function runShellGateCommand(params: {
  readonly id: string;
  readonly name: string;
  readonly command: string;
  readonly cwd: string;
  readonly timeoutSec: number;
  readonly required: boolean;
  readonly extraEnv?: Record<string, string>;
}): Promise<GateCommandResult> {
  const start = Date.now();
  return new Promise<GateCommandResult>((resolve) => {
    const child = spawn(params.command, {
      cwd: params.cwd,
      shell: true,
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

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore
      }
      setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // Ignore
        }
      }, 2_000).unref();
    }, Math.max(1, params.timeoutSec) * 1000);

    child.stdout?.on("data", (buf: Buffer) => {
      outputTail = appendBounded(outputTail, buf.toString("utf8"));
    });
    child.stderr?.on("data", (buf: Buffer) => {
      outputTail = appendBounded(outputTail, buf.toString("utf8"));
    });

    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const durationMs = Math.max(0, Date.now() - start);
      resolve({
        id: params.id,
        name: params.name,
        command: params.command,
        passed: !timedOut && exitCode === 0,
        required: params.required,
        exitCode: timedOut ? 124 : exitCode,
        durationMs,
        timedOut,
        outputTail: outputTail.trim(),
      });
    };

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

  const results: GateCommandResult[] = [];
  for (const gate of active) {
    params.onProgress?.({
      gateId: gate.id,
      gateName: gate.name,
      phase: "starting",
    });
    const gateCwd = gate.cwdRelative
      ? path.resolve(params.cwd, gate.cwdRelative)
      : params.cwd;
    const res = await runShellGateCommand({
      id: gate.id,
      name: gate.name,
      command: gate.command,
      cwd: gateCwd,
      timeoutSec: gate.timeoutSec,
      required: gate.required,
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

  for (const slot of slots) {
    params.onProgress?.({
      gateId: slot.id,
      gateName: slot.name,
      phase: "starting",
    });
    const scriptPath = path.join(dir, `${slot.id}.sh`);
    const effectiveCommand =
      slot.scriptContent.trim() && existsSync(scriptPath)
        ? slot.command.replace(/\$HOLDOUT_SCRIPT/g, scriptPath)
        : slot.command;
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
    beforeFingerprint,
    afterFingerprint,
    results,
    ranAt: Date.now(),
  };
}
