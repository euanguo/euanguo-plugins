import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

/**
 * The one process primitive the host uses.
 *
 * Commands run through `/bin/sh -c` in their own process group so a timeout or
 * a cancel kills the whole tree, not just the shell. Output is kept as a
 * bounded tail while the full stream is hashed, so proof is cheap and memory
 * cannot grow with a jumbo build.
 */

export const DEFAULT_OUTPUT_LIMIT_CHARS = 200_000;
const TERMINATE_GRACE_MS = 2_000;
const TERMINATE_HARD_WAIT_MS = 500;

export interface ShellRunOptions {
  readonly command: string;
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  readonly outputLimitChars?: number;
  readonly onOutput?: (tail: string) => void;
  readonly onChunk?: (chunk: string) => void;
  readonly extraEnv?: Readonly<Record<string, string>>;
}

export interface ShellRunResult {
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly durationMs: number;
  readonly outputTail: string;
  readonly outputDigest: string;
}

export function appendBounded(
  current: string,
  chunk: string,
  limit: number,
): string {
  const next = current + chunk;
  return next.length <= limit ? next : next.slice(next.length - limit);
}

export function killProcessTree(
  childPid: number | undefined,
  signal: NodeJS.Signals,
): void {
  if (childPid === undefined) return;
  if (process.platform !== "win32") {
    try {
      process.kill(-childPid, signal);
      return;
    } catch {
      // The group is already gone; fall through to the direct pid.
    }
  }
  try {
    process.kill(childPid, signal);
  } catch {
    // Already exited.
  }
}

export function runShellCommand(
  options: ShellRunOptions,
): Promise<ShellRunResult> {
  const startedAt = Date.now();
  const limit = options.outputLimitChars ?? DEFAULT_OUTPUT_LIMIT_CHARS;
  const digest = createHash("sha256");

  return new Promise<ShellRunResult>((resolve) => {
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let outputTail = "";
    let timeoutTimer: NodeJS.Timeout | null = null;
    let killTimer: NodeJS.Timeout | null = null;
    let hardTimer: NodeJS.Timeout | null = null;

    const child = spawn("/bin/sh", ["-c", options.command], {
      cwd: options.cwd,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        CI: "1",
        WORKFLOW_HARNESS_HOST: "1",
        ...(options.extraEnv ?? {}),
      },
    });

    const cleanup = (): void => {
      if (timeoutTimer !== null) clearTimeout(timeoutTimer);
      if (killTimer !== null) clearTimeout(killTimer);
      if (hardTimer !== null) clearTimeout(hardTimer);
      options.signal?.removeEventListener("abort", onAbort);
    };

    const finish = (exitCode: number): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        exitCode,
        timedOut,
        aborted,
        durationMs: Math.max(0, Date.now() - startedAt),
        outputTail: outputTail.trim(),
        outputDigest: digest.digest("hex"),
      });
    };

    const terminate = (): void => {
      killProcessTree(child.pid, "SIGTERM");
      killTimer = setTimeout(() => {
        killProcessTree(child.pid, "SIGKILL");
        hardTimer = setTimeout(
          () => finish(timedOut ? 124 : 130),
          TERMINATE_HARD_WAIT_MS,
        );
        hardTimer.unref();
      }, TERMINATE_GRACE_MS);
      killTimer.unref();
    };

    const onAbort = (): void => {
      aborted = true;
      terminate();
    };

    timeoutTimer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, Math.max(1, options.timeoutMs));
    timeoutTimer.unref();

    if (options.signal !== undefined) {
      if (options.signal.aborted) {
        onAbort();
      } else {
        options.signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    const onChunk = (chunk: Buffer): void => {
      digest.update(chunk);
      const text = chunk.toString("utf8");
      outputTail = appendBounded(outputTail, text, limit);
      options.onChunk?.(text);
      options.onOutput?.(outputTail);
    };
    child.stdout?.on("data", onChunk);
    child.stderr?.on("data", onChunk);

    child.on("error", () => finish(1));
    child.on("close", (code) => {
      if (timedOut) {
        finish(124);
        return;
      }
      if (aborted) {
        finish(130);
        return;
      }
      finish(code ?? 1);
    });
  });
}
