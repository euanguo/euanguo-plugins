import type {
  TrafficLedgerSummary,
  TransferJobRecord,
  WorktreeInfo,
} from "../../shared/types.ts";
import { writeSpillFile } from "../storage.ts";
import type { ThreadRepoSummary, TopologySnapshot } from "../topology/registry.ts";
import type { TransferExecutionResult } from "../transfer/coordinator.ts";
import type { DiffResultPayload } from "./context.ts";
import type { OffloadVerifyResult } from "./offload.ts";

/** Hard ceiling for default `concise` ACI tool output (~400 tokens). */
export const CONCISE_BUDGET_BYTES = 1500;
/** Threshold above which `detailed` payloads or large diffs spill to a file handle. */
export const SPILL_THRESHOLD_BYTES = 4096;
/** Maximum retained spill files in server-local storage directory. */
export const SPILL_MAX_FILES = 40;
/** Fixed bounded ring-buffer slot count for remote spills under `/tmp/gangway-spills/`. */
export const REMOTE_SPILL_MAX_SLOTS = 20;
export const REMOTE_SPILL_DIR = "/tmp/gangway-spills";

let remoteSpillCursor = 0;

function nextRemoteSpillSlotName(): string {
  const slot = remoteSpillCursor % REMOTE_SPILL_MAX_SLOTS;
  remoteSpillCursor = (remoteSpillCursor + 1) % REMOTE_SPILL_MAX_SLOTS;
  return `slot-${String(slot).padStart(2, "0")}.txt`;
}

export interface FormatOptions {
  readonly detailed?: boolean;
  readonly limit?: number;
}

export interface RemoteFileWriter {
  write(args: {
    readonly hostId?: string;
    readonly path: string;
    readonly content: string;
    readonly contentEncoding?: "utf8" | "base64";
    readonly createParents?: boolean;
  }): Promise<unknown>;
}

export interface SpillOptions {
  readonly prefix: string;
  readonly summaryLines: readonly string[];
  readonly content: string;
  readonly extension?: string;
  readonly threadHostId?: string | null;
  readonly primaryHostId?: string | null;
  readonly getStorageDir: () => string;
  readonly filesApi?: RemoteFileWriter | null;
  readonly maxFiles?: number;
  readonly nowMs?: number;
  readonly forceSpill?: boolean;
}

export interface SpillOutcome {
  readonly spilled: boolean;
  readonly text: string;
  readonly filePath: string | null;
  readonly location: "inline" | "local" | "remote";
  readonly byteLength: number;
}

export function formatBytesCompact(bytes: number): string {
  const safe = Math.max(0, Math.floor(bytes));
  if (safe < 1024) return `${safe} B`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1)} KB`;
  return `${(safe / (1024 * 1024)).toFixed(2)} MB`;
}

export function shortSha(sha: string | null | undefined): string {
  if (!sha) return "-";
  const clean = sha.trim();
  return clean.length > 8 ? clean.slice(0, 8) : clean;
}

function cell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "-";
  return String(value)
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "/")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateLine(raw: string, maxChars = 120): string {
  const clean = raw.replace(/\r?\n/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 3)}...`;
}

/**
 * Ensures `concise` output stays strictly below `CONCISE_BUDGET_BYTES` by
 * dropping trailing lines cleanly rather than slicing mid-token or mid-JSON.
 */
export function enforceConciseBudget(
  text: string,
  maxBytes = CONCISE_BUDGET_BYTES,
  nextHint = 'Use format: "detailed" or narrow limit/paths.',
): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return text;
  }
  const lines = text.split("\n");
  const suffix = `... (+trimmed to stay concise; ${nextHint})`;
  const kept: string[] = [];
  let used = Buffer.byteLength(suffix, "utf8");

  for (const line of lines) {
    const lineBytes = Buffer.byteLength(line, "utf8") + 1;
    if (used + lineBytes > maxBytes) {
      if (kept.length === 0) {
        // Hard-cap a single unexpectedly long header line on UTF-8 boundary.
        const target = Math.max(0, maxBytes - used - 4);
        const buf = Buffer.from(line, "utf8");
        let end = target;
        while (end > 0 && (buf[end]! & 0b1100_0000) === 0b1000_0000) {
          end -= 1;
        }
        kept.push(`${buf.subarray(0, end).toString("utf8")}...`);
      }
      break;
    }
    kept.push(line);
    used += lineBytes;
  }
  kept.push(suffix);
  return kept.join("\n");
}

/** Plain 1-2 line self-correcting error message per AGENT_TOOL_DESIGN.md §6. */
export function formatErrorHint(code: string, message: string, hint: string): string {
  const line1 = `Error (${cell(code)}): ${truncateLine(message, 220)}`;
  const line2 = `Hint: ${truncateLine(hint, 220)}`;
  return `${line1}\n${line2}`;
}

export function formatTopologyToon(
  snapshot: TopologySnapshot,
  opts: FormatOptions = {},
): string {
  const limit = Math.min(opts.detailed ? 200 : 12, Math.max(1, opts.limit ?? 20));
  const machines = snapshot.machines.slice(0, limit);
  const repos = snapshot.repos.slice(0, limit);

  const lines: string[] = [
    `status: ${snapshot.stale ? "stale" : "fresh"} | machines: ${snapshot.machines.length} | repos: ${snapshot.repos.length}`,
  ];

  if (machines.length > 0) {
    lines.push(`machines[${snapshot.machines.length}]{host,label,role,online,rtt}:`);
    for (const m of machines) {
      const rtt = m.rttMs !== null ? `${Math.round(m.rttMs)}ms` : "-";
      lines.push(
        `  ${cell(m.hostId)} | ${cell(m.label)} | ${cell(m.role)} | ${m.online ? "yes" : "no"} | ${rtt}`,
      );
    }
  }

  if (repos.length > 0) {
    lines.push(`repos[${snapshot.repos.length}]{repoKey,status,hosts,dirty}:`);
    for (const r of repos) {
      const hosts = r.instances.map((i) => i.hostId).join(",");
      const totalDirty = r.instances.reduce((sum, i) => sum + i.dirtyCount, 0);
      lines.push(
        `  ${cell(opts.detailed ? r.repoKey : truncateLine(r.repoKey, 28))} | ${cell(r.status)} | ${cell(hosts)} | ${totalDirty}`,
      );
      if (opts.detailed) {
        for (const inst of r.instances) {
          lines.push(
            `    - ${cell(inst.hostId)}:${cell(inst.repoPath)} branch=${cell(inst.fingerprint.currentBranch)} head=${shortSha(inst.fingerprint.headSha)} dirty=${inst.dirtyCount} untracked=${inst.untrackedCount}${inst.stale ? " stale" : ""}`,
          );
        }
      }
    }
  }

  if (!opts.detailed) {
    lines.push(`next: Use gangway_diff or gangway_inspect({ scope: "current_repo" }) to drill down.`);
    return enforceConciseBudget(lines.join("\n"));
  }
  return lines.join("\n");
}

export function formatCurrentRepoToon(
  summary: ThreadRepoSummary,
  opts: FormatOptions = {},
): string {
  const local = summary.localInstance;
  const statusLine = local
    ? `status: ${summary.stale ? "stale" : "fresh"} | repo: ${cell(summary.repoKey ?? local.displayName)} | local: ${cell(local.hostId)}:${cell(local.fingerprint.currentBranch ?? "HEAD")}@${shortSha(local.fingerprint.headSha)}`
    : `status: ${summary.stale ? "stale" : "unmatched"} | repo: ${cell(summary.repoKey ?? "unknown")}`;
  const lines: string[] = [statusLine];

  if (local) {
    lines.push(
      `local_changes: dirty=${local.dirtyCount} untracked=${local.untrackedCount}${opts.detailed ? ` path=${cell(local.repoPath)}` : ""}`,
    );
  }
  if (summary.binding) {
    lines.push(
      `binding: peer=${cell(summary.binding.peerHostId)} branch=${cell(summary.binding.peerBranch ?? "HEAD")} sticky=${summary.binding.sticky}`,
    );
  }

  const limit = Math.min(opts.detailed ? 64 : 10, Math.max(1, opts.limit ?? 20));
  const peers = summary.peers.slice(0, limit);
  if (peers.length === 0) {
    lines.push(`peers[0]: none`);
    lines.push(`next: Use gangway_inspect({ scope: "topology" }) or gangway_offload({ action: "migrate_repo" }).`);
  } else {
    lines.push(
      opts.detailed
        ? `peers[${summary.peers.length}]{host,branch,head,dirty,untracked,stale,path}:`
        : `peers[${summary.peers.length}]{host,branch,head,dirty,stale}:`,
    );
    for (const p of peers) {
      const base = `  ${cell(p.hostId)} | ${cell(p.fingerprint.currentBranch ?? "HEAD")} | ${shortSha(p.fingerprint.headSha)} | ${p.dirtyCount}`;
      lines.push(
        opts.detailed
          ? `${base} | ${p.untrackedCount} | ${p.stale ? "yes" : "no"} | ${cell(p.repoPath)}`
          : `${base} | ${p.stale ? "yes" : "no"}`,
      );
    }
    const peerDirtyTotal = peers.reduce((sum, p) => sum + p.dirtyCount, 0);
    const peerUntrackedTotal = peers.reduce((sum, p) => sum + p.untrackedCount, 0);
    if (peerDirtyTotal > 0 || peerUntrackedTotal > 0) {
      lines.push(
        `note: Peer has ${peerDirtyTotal} uncommitted / ${peerUntrackedTotal} untracked file(s); mode="commits" will not pull them (use mode="both" or "files" if needed).`,
      );
    }
    lines.push(`next: Call gangway_diff({ target: "working_tree" }) or gangway_sync({ direction: "pull" }).`);
  }

  const raw = lines.join("\n");
  return opts.detailed ? raw : enforceConciseBudget(raw);
}

export function formatJobsToon(
  jobs: readonly TransferJobRecord[],
  opts: FormatOptions = {},
): string {
  const limit = Math.min(opts.detailed ? 200 : 12, Math.max(1, opts.limit ?? 20));
  const shown = jobs.slice(0, limit);
  const activeCount = jobs.filter(
    (j) =>
      j.phase === "queued" ||
      j.phase === "probing" ||
      j.phase === "packing" ||
      j.phase === "transferring" ||
      j.phase === "applying" ||
      j.phase === "paused",
  ).length;
  const lines: string[] = [
    `status: ${activeCount} active/paused | total: ${jobs.length}`,
  ];
  if (shown.length === 0) {
    lines.push(`jobs[0]: none`);
  } else {
    lines.push(`jobs[${jobs.length}]{jobId,dir,mode,phase,src,dst,wire,chunks}:`);
    for (const j of shown) {
      lines.push(
        `  ${cell(j.jobId)} | ${cell(j.direction)} | ${cell(j.mode)} | ${cell(j.phase)} | ${cell(j.sourceHostId)} | ${cell(j.targetHostId)} | ${formatBytesCompact(j.wireBytesTransferred)} | ${j.completedChunks}/${j.totalChunks}`,
      );
      if (opts.detailed && (j.targetRef || j.worktreePath || j.errorMessage)) {
        lines.push(
          `    ref=${cell(j.targetRef)} wt=${cell(j.worktreePath)} err=${cell(j.errorMessage)}`,
        );
      }
    }
    lines.push(`next: Use gangway_job({ action: "resume"|"cancel", jobId: "..." }).`);
  }
  const raw = lines.join("\n");
  return opts.detailed ? raw : enforceConciseBudget(raw);
}

export function formatWorktreesToon(
  worktrees: readonly WorktreeInfo[],
  opts: FormatOptions = {},
): string {
  const limit = Math.min(opts.detailed ? 200 : 12, Math.max(1, opts.limit ?? 20));
  const shown = worktrees.slice(0, limit);
  const lines: string[] = [`status: ${worktrees.length} managed worktree(s)`];
  if (shown.length === 0) {
    lines.push(`worktrees[0]: none`);
  } else {
    lines.push(
      opts.detailed
        ? `worktrees[${worktrees.length}]{worktreeId,host,ref,head,repo,path}:`
        : `worktrees[${worktrees.length}]{worktreeId,host,ref,head}:`,
    );
    for (const wt of shown) {
      const base = `  ${cell(wt.worktreeId)} | ${cell(wt.hostId)} | ${cell(wt.refName ?? "HEAD")} | ${shortSha(wt.headSha)}`;
      lines.push(
        opts.detailed ? `${base} | ${cell(wt.repoPath)} | ${cell(wt.worktreePath)}` : base,
      );
    }
    lines.push(`next: Use gangway_job({ action: "cleanup_worktree", worktreeId: "..." }).`);
  }
  const raw = lines.join("\n");
  return opts.detailed ? raw : enforceConciseBudget(raw);
}

export function formatTrafficToon(
  summary: TrafficLedgerSummary,
  opts: FormatOptions = {},
): string {
  const payloadSegment =
    summary.totalPayloadBytes !== undefined && summary.totalPayloadBytes > 0
      ? ` | payload: ${formatBytesCompact(summary.totalPayloadBytes)}`
      : "";
  const controlSegment =
    summary.totalControlBytes !== undefined && summary.totalControlBytes > 0
      ? ` | ctrl: ${formatBytesCompact(summary.totalControlBytes)}`
      : "";
  const lines: string[] = [
    `window: ${summary.windowDays}d | jobs: ${summary.totalJobs} | raw: ${formatBytesCompact(summary.totalRawBytes)}${payloadSegment} | wire: ${formatBytesCompact(summary.totalWireBytes)}${controlSegment}`,
  ];
  const limit = Math.min(opts.detailed ? 100 : 10, Math.max(1, opts.limit ?? 20));
  const pairs = summary.byHostPair.slice(0, limit);
  if (pairs.length > 0) {
    lines.push(`pairs[${summary.byHostPair.length}]{src,dst,jobs,raw,wire}:`);
    for (const p of pairs) {
      lines.push(
        `  ${cell(p.sourceHostId)} | ${cell(p.targetHostId)} | ${p.jobCount} | ${formatBytesCompact(p.rawBytes)} | ${formatBytesCompact(p.wireBytes)}`,
      );
    }
  }
  if (opts.detailed && summary.recentEntries.length > 0) {
    const entries = summary.recentEntries.slice(0, limit);
    lines.push(`recent[${summary.recentEntries.length}]{jobId,mode,enc,transport,hop,raw,wire}:`);
    for (const e of entries) {
      const transportLabel = e.transportKind === "http-binary-relay" ? "http-bin" : "rpc-b64";
      lines.push(
        `  ${cell(e.jobId)} | ${cell(e.mode)} | ${cell(e.encoding)} | ${transportLabel} | ${e.doubleHop ? "2x" : "1x"} | ${formatBytesCompact(e.rawBytes)} | ${formatBytesCompact(e.wireBytes)}`,
      );
    }
  }
  const raw = lines.join("\n");
  return opts.detailed ? raw : enforceConciseBudget(raw);
}

export function formatDiffToon(
  diff: DiffResultPayload,
  opts: FormatOptions = {},
): string {
  const lines: string[] = [
    `target: ${diff.target} | peer: ${cell(diff.peerHostId)} -> local: ${cell(diff.localHostId)}`,
    `ahead: ${diff.aheadCount} | behind: ${diff.behindCount} | items: ${diff.totalFiles}${diff.isBinary ? " | binary: yes" : ""}`,
  ];

  if (diff.target === "commits") {
    if (diff.commits.length === 0) {
      lines.push(`commits[0]: up to date`);
    } else {
      lines.push(`commits[${diff.totalFiles}]{sha,subject}:`);
      for (const c of diff.commits.slice(0, opts.detailed ? 200 : 12)) {
        lines.push(`  ${shortSha(c.sha)} | ${cell(truncateLine(c.subject, opts.detailed ? 160 : 68))}`);
      }
    }
  } else if (diff.target === "working_tree") {
    if (diff.files.length === 0) {
      lines.push(`files[0]: clean match`);
    } else {
      lines.push(`files[${diff.totalFiles}]{status,size,kind,path}:`);
      for (const f of diff.files.slice(0, opts.detailed ? 200 : 12)) {
        const kind = f.isBinary ? "bin" : f.isLfs ? "lfs" : f.isUntracked ? "new" : "txt";
        lines.push(
          `  ${cell(f.status)} | ${formatBytesCompact(f.sizeBytes)} | ${kind} | ${cell(f.relativePathNfc)}`,
        );
      }
    }
  } else if (diff.isBinary) {
    lines.push(`note: Binary file diff omitted; sync via isolated_worktree to inspect.`);
  }

  if (diff.patch) {
    if (opts.detailed) {
      lines.push("", diff.patch);
    } else {
      const preview = diff.patch.split("\n").slice(0, 12).join("\n");
      lines.push(`patch_preview:\n${preview}`);
    }
  }

  if (!opts.detailed) {
    lines.push(`next: Use format: "detailed" (spills >4 KB) or gangway_sync({ direction: "pull" }).`);
    return enforceConciseBudget(lines.join("\n"));
  }
  return lines.join("\n");
}

export function formatSyncResultToon(
  result: TransferExecutionResult,
  opts: FormatOptions = {},
): string {
  const lines: string[] = [
    `status: ${result.status}`,
    `message: ${truncateLine(result.message, 180)}`,
  ];
  if (result.job) {
    const transportTag =
      opts.detailed && result.job.transportKind
        ? ` | transport: ${cell(result.job.transportKind)}`
        : "";
    lines.push(
      `job: ${cell(result.job.jobId)} | phase: ${result.job.phase} | wire: ${formatBytesCompact(result.job.wireBytesTransferred)} | enc: ${cell(result.job.encoding)}${transportTag}`,
    );
    if (result.job.targetRef) lines.push(`targetRef: ${cell(result.job.targetRef)}`);
    if (result.job.worktreePath) lines.push(`worktree: ${cell(result.job.worktreePath)}`);
  } else if (result.estimate) {
    const approxTag = result.estimate.approximate ? " (approx)" : "";
    const transportTag = result.estimate.transportKind
      ? ` transport=${cell(result.estimate.transportKind)}`
      : "";
    lines.push(
      `estimate: commits=${result.estimate.commitCount} files=${result.estimate.fileCount} wire=${formatBytesCompact(result.estimate.estimatedWireBytes)}${approxTag} enc=${result.estimate.encoding}${transportTag}`,
    );
  }
  if (opts.detailed && result.error) {
    lines.push(`reassurance: ${result.error.dataReassurance}`);
    lines.push(`detail: ${result.error.technicalDetail}`);
  }
  const raw = lines.join("\n");
  return opts.detailed ? raw : enforceConciseBudget(raw);
}

export function formatJobToon(
  info: {
    readonly action: string;
    readonly status: string;
    readonly jobId?: string | null;
    readonly worktreeId?: string | null;
    readonly refName?: string | null;
    readonly message: string;
    readonly job?: TransferJobRecord | null;
  },
  opts: FormatOptions = {},
): string {
  const lines: string[] = [
    `status: ${cell(info.status)} | action: ${cell(info.action)}`,
    `message: ${truncateLine(info.message, 180)}`,
  ];
  if (info.jobId) lines.push(`jobId: ${cell(info.jobId)}`);
  if (info.worktreeId) lines.push(`worktreeId: ${cell(info.worktreeId)}`);
  if (info.refName) lines.push(`refName: ${cell(info.refName)}`);
  if (info.job) {
    lines.push(
      `progress: ${info.job.completedChunks}/${info.job.totalChunks} chunks | wire: ${formatBytesCompact(info.job.wireBytesTransferred)}`,
    );
  }
  const raw = lines.join("\n");
  return opts.detailed ? raw : enforceConciseBudget(raw);
}

export function formatOffloadToon(
  info: {
    readonly action: "migrate_repo" | "offload_verify";
    readonly status: string;
    readonly message: string;
    readonly sourceRegistered?: boolean;
    readonly offload?: OffloadVerifyResult | null;
    readonly syncResult?: TransferExecutionResult | null;
  },
  opts: FormatOptions = {},
): string {
  const lines: string[] = [
    `status: ${cell(info.status)} | action: ${info.action}`,
    `message: ${truncateLine(info.message, 180)}`,
  ];
  const job = info.offload?.syncResult.job ?? info.syncResult?.job ?? null;
  if (job) {
    lines.push(
      `job: ${cell(job.jobId)} | wire: ${formatBytesCompact(job.wireBytesTransferred)}`,
    );
  }
  if (info.sourceRegistered !== undefined) {
    lines.push(`sourceRegistered: ${info.sourceRegistered ? "yes" : "no"}`);
  }
  if (info.offload?.worktree) {
    lines.push(
      `worktree: ${cell(info.offload.worktree.worktreeId)} | path: ${cell(info.offload.worktree.worktreePath)}`,
    );
  }
  if (info.offload?.spawnedThreadId) {
    lines.push(
      `verifyThread: ${cell(info.offload.spawnedThreadId)} | autoCleanup: ${info.offload.autoCleanup ? "yes" : "no"}`,
    );
  }
  const raw = lines.join("\n");
  return opts.detailed ? raw : enforceConciseBudget(raw);
}

/**
 * Remote-aware spill helper per AGENT_TOOL_DESIGN.md §4.
 * Writes payloads >4 KB onto the calling thread's own machine when remote
 * (`bb.sdk.files.write` under `/tmp/gangway-spills/`), otherwise atomically
 * inside server-local `<storageDir>/spills/` pruned to the latest 40 files.
 */
export async function spillOversizedOutput(options: SpillOptions): Promise<SpillOutcome> {
  const byteLength = Buffer.byteLength(options.content, "utf8");
  if (!options.forceSpill && byteLength <= SPILL_THRESHOLD_BYTES) {
    return {
      spilled: false,
      text: options.content,
      filePath: null,
      location: "inline",
      byteLength,
    };
  }

  const nowMs = options.nowMs ?? Date.now();
  const ext = options.extension ?? "txt";
  const isRemoteThread = Boolean(
    options.threadHostId &&
      options.primaryHostId &&
      options.threadHostId !== options.primaryHostId &&
      options.filesApi,
  );

  if (isRemoteThread) {
    // Use bounded rolling slots so remote `/tmp/gangway-spills/` never grows unboundedly.
    const fileName = nextRemoteSpillSlotName();
    const remotePath = `${REMOTE_SPILL_DIR}/${fileName}`;
    try {
      await options.filesApi!.write({
        hostId: options.threadHostId!,
        path: remotePath,
        content: options.content,
        contentEncoding: "utf8",
        createParents: true,
      });
      const sizeLabel = formatBytesCompact(byteLength);
      const lines = [
        ...options.summaryLines.slice(0, 3),
        `full_payload: ${remotePath} (${sizeLabel}, host: ${options.threadHostId}) — inspect selectively with read_file(StartLine, EndLine)`,
      ];
      return {
        spilled: true,
        text: lines.join("\n"),
        filePath: remotePath,
        location: "remote",
        byteLength,
      };
    } catch {
      // Fall through to server-local spill with honest host note.
      const localRes = writeSpillFile(options.getStorageDir(), {
        prefix: options.prefix,
        extension: ext,
        content: options.content,
        maxFiles: options.maxFiles ?? SPILL_MAX_FILES,
        nowMs,
      });
      const sizeLabel = formatBytesCompact(localRes.byteLength);
      const lines = [
        ...options.summaryLines.slice(0, 3),
        `note: Remote spill to ${options.threadHostId} failed; saved on server host instead.`,
        `full_payload: ${localRes.filePath} (${sizeLabel}) — inspect selectively with read_file(StartLine, EndLine)`,
      ];
      return {
        spilled: true,
        text: lines.join("\n"),
        filePath: localRes.filePath,
        location: "local",
        byteLength: localRes.byteLength,
      };
    }
  }

  const localRes = writeSpillFile(options.getStorageDir(), {
    prefix: options.prefix,
    extension: ext,
    content: options.content,
    maxFiles: options.maxFiles ?? SPILL_MAX_FILES,
    nowMs,
  });
  const sizeLabel = formatBytesCompact(localRes.byteLength);
  const lines = [
    ...options.summaryLines.slice(0, 3),
    `full_payload: ${localRes.filePath} (${sizeLabel}) — inspect selectively with read_file(StartLine, EndLine)`,
  ];
  return {
    spilled: true,
    text: lines.join("\n"),
    filePath: localRes.filePath,
    location: "local",
    byteLength: localRes.byteLength,
  };
}
