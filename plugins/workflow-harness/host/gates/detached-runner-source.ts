import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "../support/fs-safe.ts";
import { sha256Hex } from "../support/hash.ts";

/**
 * Self-contained ES module source for the detached gate runner.
 *
 * `bb plugin build .` bundles `host.ts` into a single file, so the runner is
 * kept inline and written content-addressed to `<hostDataDir>/jobs/runner-<sha8>.mjs`.
 * Plugin upgrades therefore never execute a stale runner script.
 */
export const DETACHED_RUNNER_SOURCE = String.raw`import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const manifestPath = process.argv[2];
if (!manifestPath) process.exit(2);
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const jobsDir = path.dirname(manifestPath);
const jobId = String(manifest.jobId);
const cancelPath = path.join(jobsDir, jobId + ".cancel");
const donePath = path.join(jobsDir, jobId + ".done.json");
const alivePath = path.join(jobsDir, jobId + ".alive");
const MAX_LOG_BYTES = 10 * 1024 * 1024;
const MAX_OUTPUT_TAIL = 200000;
const MAX_EXCERPT_TAIL = 20000;
const HEARTBEAT_MS = 2000;
const CANCEL_POLL_MS = 250;
const TERM_GRACE_MS = 3000;
const IS_WIN = process.platform === "win32";

function captureStart(pid) {
  if (IS_WIN || !pid) return null;
  try {
    const result = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 2000 });
    const text = result.status === 0 && typeof result.stdout === "string" ? result.stdout.trim() : "";
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

function atomicWriteJson(filePath, value) {
  const temp = path.join(path.dirname(filePath), "." + path.basename(filePath) + "." + process.pid + ".tmp");
  writeFileSync(temp, JSON.stringify(value));
  renameSync(temp, filePath);
}

function appendBounded(current, chunk, limit) {
  const next = current + chunk;
  return next.length <= limit ? next : next.slice(next.length - limit);
}

function createLogWriter(logPath) {
  let fd = null;
  let bytes = 0;
  let capped = false;
  try {
    if (logPath) {
      mkdirSync(path.dirname(logPath), { recursive: true });
      fd = openSync(logPath, "a");
    }
  } catch {
    fd = null;
  }
  return {
    write(text) {
      if (fd === null || capped) return;
      const buf = Buffer.from(text, "utf8");
      try {
        if (bytes + buf.length > MAX_LOG_BYTES) {
          capped = true;
          const remain = Math.max(0, MAX_LOG_BYTES - bytes);
          let end = Math.min(remain, buf.length);
          while (end > 0 && end < buf.length && (buf[end] & 0xc0) === 0x80) end -= 1;
          if (end < remain && end < buf.length && buf[end] >= 0xc0) {
            const lead = buf[end];
            const seqLen = lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
            if (end + seqLen <= remain) end += seqLen;
          }
          if (end > 0) writeSync(fd, buf.subarray(0, end));
          writeSync(fd, "\n... [log capped at 10 MB]\n");
          bytes = MAX_LOG_BYTES;
        } else {
          writeSync(fd, buf);
          bytes += buf.length;
        }
      } catch {
        /* best effort */
      }
    },
    close() {
      if (fd === null) return;
      try {
        closeSync(fd);
      } catch {
        /* best effort */
      }
      fd = null;
    },
  };
}

const FAILURE_RE = /(?:\(fail\)|FAIL\s|^\s*error:|Expected:|Received:|AssertionError|TS\d{4}:)/mu;
function excerptFrom(text) {
  const hits = [];
  const seen = new Set();
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line || !FAILURE_RE.test(raw) || seen.has(line)) continue;
    seen.add(line);
    hits.push(line.replace(/\s+/gu, " ").slice(0, 180));
    if (hits.length >= 4) break;
  }
  if (hits.length > 0) return hits.join(" | ").slice(0, 1000);
  const tail = text.trim().slice(-400).replace(/\s+/gu, " ");
  return tail.length > 0 ? tail.slice(0, 1000) : null;
}

manifest.pid = process.pid;
manifest.pgid = null;
manifest.processStartTime = captureStart(process.pid);
manifest.heartbeatAt = Date.now();
manifest.commandResults = Array.isArray(manifest.commandResults) ? manifest.commandResults : [];
manifest.currentIndex = 0;
manifest.progressPct = 0;
manifest.outputTail = typeof manifest.outputTail === "string" ? manifest.outputTail : "";
manifest.finishedAt = null;
manifest.timedOut = false;

const logWriter = createLogWriter(manifest.logPath);
let aliveFd = null;
try {
  aliveFd = openSync(alivePath, "w");
  writeSync(aliveFd, String(process.pid));
} catch {
  aliveFd = null;
}

let finalized = false;
let cancelRequested = false;
let timeoutFired = false;
let activeChild = null;
let activeKillTimer = null;
let lastFlush = 0;

function writeManifest() {
  try {
    manifest.heartbeatAt = Date.now();
    atomicWriteJson(manifestPath, manifest);
    lastFlush = manifest.heartbeatAt;
  } catch {
    /* best effort */
  }
}

function maybeFlushManifest(force) {
  const now = Date.now();
  if (!force && now - lastFlush < 400) return;
  writeManifest();
}

function createDone(status, exitCode, extra) {
  const payload = {
    version: 1,
    jobId,
    status,
    exitCode,
    timedOut: Boolean(extra && extra.timedOut),
    finishedAt: (extra && extra.finishedAt) || Date.now(),
    outputTail: manifest.outputTail || "",
    logPath: manifest.logPath || null,
    commandResults: manifest.commandResults || [],
    startedAt: manifest.startedAt || null,
  };
  let fd = null;
  try {
    fd = openSync(donePath, "wx");
    writeSync(fd, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* best effort */
      }
    }
  }
}

function killActive(signal) {
  const child = activeChild;
  if (!child || !child.pid) return;
  const pid = child.pid;
  if (IS_WIN) {
    try {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      /* best effort */
    }
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      /* already exited */
    }
  }
}

function terminateActive() {
  killActive("SIGTERM");
  if (activeKillTimer === null) {
    activeKillTimer = setTimeout(() => {
      killActive("SIGKILL");
      activeKillTimer = null;
    }, TERM_GRACE_MS);
    if (activeKillTimer.unref) activeKillTimer.unref();
  }
}

const heartbeatTimer = setInterval(() => {
  if (!finalized) writeManifest();
}, HEARTBEAT_MS);

const cancelTimer = setInterval(() => {
  if (finalized) return;
  if (existsSync(cancelPath) && !cancelRequested) {
    cancelRequested = true;
    terminateActive();
  }
}, CANCEL_POLL_MS);

const timeoutMs = Math.max(1, Number(manifest.timeoutSec || 3600)) * 1000;
const timeoutTimer = setTimeout(() => {
  if (finalized) return;
  timeoutFired = true;
  terminateActive();
}, timeoutMs);

function spawnCommand(command, accumulated) {
  return new Promise((resolve) => {
    const env = Object.assign({}, process.env, { CI: "1", WORKFLOW_HARNESS_HOST: "1" });
    const child = IS_WIN
      ? spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", command], {
          cwd: manifest.repoPath,
          stdio: ["ignore", "pipe", "pipe"],
          env,
        })
      : spawn("/bin/sh", ["-c", command], {
          cwd: manifest.repoPath,
          detached: true,
          stdio: ["ignore", "pipe", "pipe"],
          env,
        });
    activeChild = child;
    manifest.pgid = child.pid || null;
    writeManifest();
    let settled = false;
    let outputChunk = "";
    let excerptChunk = "";
    const startedAt = Date.now();
    const onData = (chunk) => {
      const text = chunk.toString("utf8");
      logWriter.write(text);
      outputChunk = appendBounded(outputChunk, text, MAX_OUTPUT_TAIL);
      excerptChunk = appendBounded(excerptChunk, text, MAX_EXCERPT_TAIL);
      manifest.outputTail = appendBounded(accumulated, outputChunk, MAX_OUTPUT_TAIL);
      maybeFlushManifest(false);
    };
    if (child.stdout) child.stdout.on("data", onData);
    if (child.stderr) child.stderr.on("data", onData);
    const finish = (code) => {
      if (settled) return;
      settled = true;
      activeChild = null;
      manifest.pgid = null;
      resolve({
        command,
        exitCode: code === null || code === undefined ? 1 : code,
        durationMs: Math.max(0, Date.now() - startedAt),
        outputChunk,
        excerptChunk,
      });
    };
    child.on("error", () => finish(1));
    child.on("close", (code) => finish(code));
  });
}

async function finalize(status, exitCode) {
  if (finalized) return;
  finalized = true;
  clearInterval(heartbeatTimer);
  clearInterval(cancelTimer);
  clearTimeout(timeoutTimer);
  if (activeKillTimer !== null) clearTimeout(activeKillTimer);
  manifest.finishedAt = Date.now();
  manifest.heartbeatAt = manifest.finishedAt;
  manifest.progressPct = status === "cancelled" ? (manifest.progressPct || 0) : 100;
  manifest.timedOut = status === "failed" && timeoutFired;
  writeManifest();
  logWriter.close();
  try {
    if (existsSync(alivePath)) unlinkSync(alivePath);
  } catch {
    /* best effort */
  }
  if (aliveFd !== null) {
    try {
      closeSync(aliveFd);
    } catch {
      /* best effort */
    }
    aliveFd = null;
  }
  createDone(status, exitCode, { timedOut: manifest.timedOut, finishedAt: manifest.finishedAt });
  process.exit(0);
}

function onTerminate() {
  if (finalized) return;
  cancelRequested = true;
  if (activeChild) {
    terminateActive();
    const forceDone = setTimeout(() => { void finalize("cancelled", null); }, TERM_GRACE_MS + 300);
    if (forceDone.unref) forceDone.unref();
    return;
  }
  void finalize("cancelled", null);
}
process.on("SIGTERM", onTerminate);
process.on("SIGINT", onTerminate);

async function main() {
  const commands = Array.isArray(manifest.commands) ? manifest.commands.map(String) : [];
  writeManifest();
  let accumulated = "";
  for (let index = 0; index < commands.length; index += 1) {
    if (cancelRequested || timeoutFired) break;
    const command = commands[index];
    manifest.currentIndex = index;
    manifest.progressPct = Math.min(100, Math.round((index / Math.max(1, commands.length)) * 100));
    logWriter.write("\n$ " + command + "\n");
    writeManifest();
    const result = await spawnCommand(command, accumulated);
    accumulated = appendBounded(accumulated, "\n$ " + command + "\n" + result.outputChunk + "\n", MAX_OUTPUT_TAIL);
    manifest.outputTail = accumulated;
    const timedOut = timeoutFired && !cancelRequested;
    const exitCode = timedOut ? 124 : result.exitCode;
    const failed = !cancelRequested && (timedOut || exitCode !== 0);
    const entry = {
      command,
      exitCode: cancelRequested ? null : exitCode,
      durationMs: result.durationMs,
      timedOut: timedOut && !cancelRequested,
      ...(failed ? { failureExcerpt: excerptFrom(result.excerptChunk) } : {}),
    };
    manifest.commandResults = [...(manifest.commandResults || []), entry];
    writeManifest();
    if (cancelRequested) {
      await finalize("cancelled", null);
      return;
    }
    if (timedOut || exitCode !== 0) {
      await finalize("failed", timedOut ? 124 : exitCode);
      return;
    }
  }
  if (cancelRequested) {
    await finalize("cancelled", null);
    return;
  }
  if (timeoutFired) {
    await finalize("failed", 124);
    return;
  }
  manifest.currentIndex = commands.length;
  manifest.progressPct = 100;
  await finalize("succeeded", 0);
}

main().catch((error) => {
  try {
    manifest.outputTail = appendBounded(manifest.outputTail || "", "\n[runner error] " + String(error), MAX_OUTPUT_TAIL);
  } catch {
    /* ignore */
  }
  void finalize("failed", 1);
});
`;

const RUNNER_SOURCE_HASH = sha256Hex(DETACHED_RUNNER_SOURCE);

export function runnerScriptPath(hostDataDir: string): string {
  const directory = path.join(hostDataDir, "jobs");
  mkdirSync(directory, { recursive: true });
  return path.join(directory, `runner-${RUNNER_SOURCE_HASH.slice(0, 8)}.mjs`);
}

/** Write the content-addressed runner once; an existing file is byte-identical. */
export function ensureDetachedRunner(hostDataDir: string): string {
  const scriptPath = runnerScriptPath(hostDataDir);
  if (!existsSync(scriptPath)) {
    writeFileAtomic(scriptPath, DETACHED_RUNNER_SOURCE);
  }
  return scriptPath;
}
