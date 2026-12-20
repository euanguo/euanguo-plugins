import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "../support/fs-safe.ts";
import { sha256Hex } from "../support/hash.ts";

/**
 * Content-addressed standalone ESM source for Belay's detached gate worker.
 *
 * Writes `.meta.json`, `.progress.json`, and `.log`, polls `.cancel`, and
 * finalizes atomically via `O_EXCL` `.done.json`. Argv array commands execute
 * with `shell: false`; pre-configured gate command strings from `.belay/config.json`
 * execute via an explicit controlled shell.
 */
const DETACHED_RUNNER_SOURCE = String.raw`import { closeSync, existsSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const metaPath = process.argv[2];
if (!metaPath) process.exit(2);
const meta = JSON.parse(readFileSync(metaPath, "utf8"));
const jobsDir = path.dirname(metaPath);
const jobId = String(meta.jobId);
const runtimePath = path.join(jobsDir, jobId + ".runtime.json");
const progressPath = path.join(jobsDir, jobId + ".progress.json");
const cancelPath = path.join(jobsDir, jobId + ".cancel");
const donePath = path.join(jobsDir, jobId + ".done.json");
const MAX_LOG_BYTES = 10 * 1024 * 1024;
const MAX_OUTPUT_TAIL = 200000;
const MAX_EXCERPT_TAIL = 20000;
const HEARTBEAT_MS = 2000;
const CANCEL_POLL_MS = 200;
const TERM_GRACE_MS = 2500;
const IS_WIN = process.platform === "win32";

function captureStart(pid) {
  if (IS_WIN || !pid) return null;
  try {
    const res = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 2000 });
    const text = res.status === 0 && typeof res.stdout === "string" ? res.stdout.trim() : "";
    return text.length > 0 ? text : null;
  } catch { return null; }
}

function atomicJson(filePath, value) {
  const tmp = path.join(path.dirname(filePath), "." + path.basename(filePath) + "." + process.pid + ".tmp");
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, filePath);
}

function appendBounded(current, chunk, limit) {
  const next = current + chunk;
  return next.length <= limit ? next : next.slice(next.length - limit);
}

function formatCommand(spec) {
  return Array.isArray(spec) ? spec.join(" ") : String(spec);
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
  } catch { fd = null; }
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
      } catch { /* best effort */ }
    },
    close() {
      if (fd === null) return;
      try { closeSync(fd); } catch { /* best effort */ }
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

const progress = {
  version: 1,
  jobId,
  ledgerId: meta.ledgerId,
  heartbeatAt: Date.now(),
  currentIndex: 0,
  progressPct: 0,
  outputTail: "",
  commandResults: [],
};

const runtime = {
  pid: process.pid,
  pgid: null,
  pgidStartTime: null,
  processStartTime: captureStart(process.pid),
  finishedAt: null,
  timedOut: false,
};

const logWriter = createLogWriter(meta.logPath);
let finalized = false;
let cancelRequested = false;
let timeoutFired = false;
let activeChild = null;
let activeKillTimer = null;
let lastFlush = 0;

function writeMeta() {
  try { atomicJson(runtimePath, runtime); } catch { /* best effort */ }
}

function writeProgress(force) {
  const now = Date.now();
  if (!force && now - lastFlush < 300) return;
  try {
    progress.heartbeatAt = now;
    atomicJson(progressPath, progress);
    lastFlush = now;
  } catch { /* best effort */ }
}

function createDone(status, exitCode, timedOut, finishedAt) {
  const payload = {
    version: 1,
    jobId,
    ledgerId: meta.ledgerId,
    status,
    exitCode,
    timedOut,
    startedAt: meta.startedAt || null,
    finishedAt,
    outputTail: progress.outputTail || "",
    logPath: meta.logPath || null,
    commandResults: progress.commandResults || [],
  };
  const tmpPath = path.join(jobsDir, "." + jobId + ".done." + process.pid + "." + Date.now().toString(36) + ".tmp");
  const buf = Buffer.from(JSON.stringify(payload), "utf8");
  let fd = null;
  try {
    fd = openSync(tmpPath, "wx", 0o600);
    let offset = 0;
    while (offset < buf.length) {
      offset += writeSync(fd, buf, offset, buf.length - offset);
    }
    closeSync(fd);
    fd = null;
    linkSync(tmpPath, donePath);
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* best effort */ }
    }
    try { unlinkSync(tmpPath); } catch { /* best effort */ }
  }
}

function killActive(signal) {
  const child = activeChild;
  if (!child || !child.pid) return;
  const pid = child.pid;
  if (IS_WIN) {
    try { spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* best effort */ }
    return;
  }
  try { process.kill(-pid, signal); } catch {
    try { process.kill(pid, signal); } catch { /* already exited */ }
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

const heartbeatTimer = setInterval(() => { if (!finalized) writeProgress(true); }, HEARTBEAT_MS);
const cancelTimer = setInterval(() => {
  if (!finalized && existsSync(cancelPath) && !cancelRequested) {
    cancelRequested = true;
    terminateActive();
  }
}, CANCEL_POLL_MS);

const timeoutMs = Math.max(1, Number(meta.timeoutSec || 3600)) * 1000;
const timeoutTimer = setTimeout(() => {
  if (finalized) return;
  timeoutFired = true;
  terminateActive();
}, timeoutMs);

function spawnCommand(spec, accumulated) {
  return new Promise((resolve) => {
    const env = Object.assign({}, process.env, { CI: "1", BELAY_HOST: "1" });
    delete env.BELAY_SEAT_TOKEN;
    delete env.BELAY_SEAT_TOKEN_FILE;
    let child;
    if (Array.isArray(spec)) {
      const cmd = String(spec[0] || "");
      const args = spec.slice(1).map(String);
      child = spawn(cmd, args, {
        cwd: meta.repoPath,
        shell: false,
        detached: !IS_WIN,
        stdio: ["ignore", "pipe", "pipe"],
        env,
      });
    } else if (IS_WIN) {
      child = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", String(spec)], {
        cwd: meta.repoPath,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        env,
      });
    } else {
      child = spawn("/bin/sh", ["-c", String(spec)], {
        cwd: meta.repoPath,
        shell: false,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env,
      });
    }
    activeChild = child;
    runtime.pgid = child.pid || null;
    runtime.pgidStartTime = child.pid ? captureStart(child.pid) : null;
    writeMeta();
    let settled = false;
    let outputChunk = "";
    let excerptChunk = "";
    const startedAt = Date.now();
    const onData = (chunk) => {
      const text = chunk.toString("utf8");
      logWriter.write(text);
      outputChunk = appendBounded(outputChunk, text, MAX_OUTPUT_TAIL);
      excerptChunk = appendBounded(excerptChunk, text, MAX_EXCERPT_TAIL);
      progress.outputTail = appendBounded(accumulated, outputChunk, MAX_OUTPUT_TAIL);
      writeProgress(false);
    };
    if (child.stdout) child.stdout.on("data", onData);
    if (child.stderr) child.stderr.on("data", onData);
    const finish = (code) => {
      if (settled) return;
      settled = true;
      activeChild = null;
      runtime.pgid = null;
      runtime.pgidStartTime = null;
      writeMeta();
      resolve({
        command: formatCommand(spec),
        exitCode: code === null || code === undefined ? 1 : code,
        durationMs: Math.max(0, Date.now() - startedAt),
        outputChunk,
        excerptChunk,
      });
    };
    child.on("error", (err) => {
      logWriter.write("\n[spawn error] " + String(err) + "\n");
      finish(1);
    });
    child.on("close", (code) => finish(code));
  });
}

function finalize(status, exitCode) {
  if (finalized) return;
  finalized = true;
  clearInterval(heartbeatTimer);
  clearInterval(cancelTimer);
  clearTimeout(timeoutTimer);
  if (activeKillTimer !== null) clearTimeout(activeKillTimer);
  const finishedAt = Date.now();
  const timedOut = status === "timed_out";
  runtime.finishedAt = finishedAt;
  runtime.timedOut = timedOut;
  progress.heartbeatAt = finishedAt;
  progress.progressPct = status === "cancelled" ? progress.progressPct : 100;
  writeMeta();
  writeProgress(true);
  logWriter.close();
  createDone(status, exitCode, timedOut, finishedAt);
  process.exit(0);
}

function onTerminate() {
  if (finalized) return;
  cancelRequested = true;
  if (activeChild) {
    terminateActive();
    const forceDone = setTimeout(() => finalize("cancelled", null), TERM_GRACE_MS + 300);
    if (forceDone.unref) forceDone.unref();
    return;
  }
  finalize("cancelled", null);
}
process.on("SIGTERM", onTerminate);
process.on("SIGINT", onTerminate);

async function main() {
  const commands = Array.isArray(meta.commands) ? meta.commands : [];
  writeMeta();
  writeProgress(true);
  let accumulated = "";
  for (let index = 0; index < commands.length; index += 1) {
    if (cancelRequested || timeoutFired) break;
    const spec = commands[index];
    const display = formatCommand(spec);
    progress.currentIndex = index;
    progress.progressPct = Math.min(100, Math.round((index / Math.max(1, commands.length)) * 100));
    logWriter.write("\n$ " + display + "\n");
    writeProgress(true);
    const result = await spawnCommand(spec, accumulated);
    accumulated = appendBounded(accumulated, "\n$ " + display + "\n" + result.outputChunk + "\n", MAX_OUTPUT_TAIL);
    progress.outputTail = accumulated;
    const timedOut = timeoutFired && !cancelRequested;
    const exitCode = timedOut ? 124 : result.exitCode;
    const failed = !cancelRequested && (timedOut || exitCode !== 0);
    progress.commandResults = [
      ...progress.commandResults,
      {
        command: result.command,
        exitCode: cancelRequested ? null : exitCode,
        durationMs: result.durationMs,
        timedOut,
        ...(failed ? { failureExcerpt: excerptFrom(result.excerptChunk) } : {}),
      },
    ];
    writeProgress(true);
    if (cancelRequested) { finalize("cancelled", null); return; }
    if (timedOut) { finalize("timed_out", 124); return; }
    if (exitCode !== 0) { finalize("failed", exitCode); return; }
  }
  if (cancelRequested) { finalize("cancelled", null); return; }
  if (timeoutFired) { finalize("timed_out", 124); return; }
  progress.currentIndex = commands.length;
  progress.progressPct = 100;
  finalize("passed", 0);
}

main().catch((err) => {
  try { progress.outputTail = appendBounded(progress.outputTail || "", "\n[runner error] " + String(err), MAX_OUTPUT_TAIL); } catch { /* ignore */ }
  finalize("failed", 1);
});
`;

const RUNNER_SOURCE_HASH = sha256Hex(DETACHED_RUNNER_SOURCE);

function runnerScriptPath(hostDataDir: string): string {
  const dir = path.join(hostDataDir, "jobs");
  mkdirSync(dir, { recursive: true });
  return path.join(dir, `runner-${RUNNER_SOURCE_HASH.slice(0, 8)}.mjs`);
}

/** Writes the content-addressed detached runner once; existing files are byte-identical. */
export function ensureDetachedRunner(hostDataDir: string): string {
  const scriptPath = runnerScriptPath(hostDataDir);
  if (!existsSync(scriptPath)) {
    writeFileAtomic(scriptPath, DETACHED_RUNNER_SOURCE, { mode: 0o600 });
  }
  return scriptPath;
}
