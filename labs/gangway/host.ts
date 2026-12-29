import { execFileSync } from "node:child_process";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { gangwayHostContract, gangwayHostSignals } from "./src/shared/contract.ts";
import { DEFAULT_LAN_CHUNK_BYTES } from "./src/shared/policy-rules.ts";
import type { HostCapabilities, SupportedEncoding } from "./src/shared/types.ts";
import {
  applyBundle,
  cloneFromBundle,
  createBundleJobManager,
  deleteRef,
} from "./src/host/bundle-ops.ts";
import {
  applyFileDelta,
  collectFileManifest,
  detectSupportedEncodings,
  packFileDelta,
} from "./src/host/file-delta.ts";
import { inspectRepo, readDiff, scanRepos } from "./src/host/git-probe.ts";
import { cleanupTransfers, readChunk, writeChunk } from "./src/host/transfer-store.ts";
import { createRepoWatcherManager } from "./src/host/watcher.ts";
import {
  createIsolatedWorktree,
  listManagedWorktrees,
  removeIsolatedWorktree,
} from "./src/host/worktree-ops.ts";

const bundleJobs = createBundleJobManager();
const watchers = createRepoWatcherManager();
let lastDataDir: string | null = null;

function rememberDataDir(dataDir: string): string {
  lastDataDir = dataDir;
  return dataDir;
}

function detectGitVersion(): string | null {
  try {
    const out = execFileSync("git", ["--version"], {
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out.length > 0 ? out.slice(0, 128) : null;
  } catch {
    return null;
  }
}

function probeHostCapabilities(): Omit<HostCapabilities, "supportedEncodings"> & {
  supportedEncodings: SupportedEncoding[];
} {
  return {
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    supportedEncodings: detectSupportedEncodings(),
    gitVersion: detectGitVersion(),
    maxChunkBytes: DEFAULT_LAN_CHUNK_BYTES,
  };
}

export default experimental_defineHostEntry({
  contract: gangwayHostContract,
  experimental_signals: gangwayHostSignals,
  handlers: {
    probeCapabilities: (_input, context) => {
      rememberDataDir(context.experimental_paths.dataDir);
      return probeHostCapabilities();
    },
    scanRepos: (input, context) => {
      rememberDataDir(context.experimental_paths.dataDir);
      return scanRepos(input, context.signal);
    },
    inspectRepo: (input, context) => {
      rememberDataDir(context.experimental_paths.dataDir);
      return inspectRepo(input, context.signal);
    },
    startBundleJob: (input, context) => {
      rememberDataDir(context.experimental_paths.dataDir);
      return bundleJobs.startBundleJob(input, context);
    },
    bundleJobStatus: (input, context) =>
      bundleJobs.bundleJobStatus(rememberDataDir(context.experimental_paths.dataDir), input),
    readChunk: (input, context) =>
      readChunk(rememberDataDir(context.experimental_paths.dataDir), input),
    writeChunk: (input, context) =>
      writeChunk(rememberDataDir(context.experimental_paths.dataDir), input),
    applyBundle: (input, context) =>
      applyBundle(rememberDataDir(context.experimental_paths.dataDir), input, context.signal),
    collectFileManifest: (input, context) => {
      rememberDataDir(context.experimental_paths.dataDir);
      return collectFileManifest(input, context.signal);
    },
    packFileDelta: (input, context) =>
      packFileDelta(rememberDataDir(context.experimental_paths.dataDir), input, context.signal),
    applyFileDelta: (input, context) =>
      applyFileDelta(rememberDataDir(context.experimental_paths.dataDir), input, context.signal),
    createIsolatedWorktree: (input, context) =>
      createIsolatedWorktree(
        rememberDataDir(context.experimental_paths.dataDir),
        input,
        context.signal,
      ),
    removeIsolatedWorktree: (input, context) =>
      removeIsolatedWorktree(
        rememberDataDir(context.experimental_paths.dataDir),
        input,
        context.signal,
      ),
    listManagedWorktrees: (input, context) =>
      listManagedWorktrees(rememberDataDir(context.experimental_paths.dataDir), input),
    watchRepo: (input, context) => {
      rememberDataDir(context.experimental_paths.dataDir);
      return watchers.watchRepo(input, context);
    },
    unwatchRepo: (input) => watchers.unwatchRepo(input),
    cleanupTransfers: (input, context) => {
      const dataDir = rememberDataDir(context.experimental_paths.dataDir);
      const preserved = [...new Set([...input.preserveJobIds, ...bundleJobs.getActiveJobIds()])];
      return cleanupTransfers(dataDir, { ...input, preserveJobIds: preserved });
    },
    readDiff: (input, context) => {
      rememberDataDir(context.experimental_paths.dataDir);
      return readDiff(input, context.signal);
    },
    cloneFromBundle: (input, context) =>
      cloneFromBundle(rememberDataDir(context.experimental_paths.dataDir), input, context.signal),
    deleteRef: (input, context) => {
      rememberDataDir(context.experimental_paths.dataDir);
      return deleteRef(input, context.signal);
    },
  },
  dispose: async () => {
    await watchers.disposeAll();
    const activeIds = bundleJobs.getActiveJobIds();
    await bundleJobs.disposeAll();
    if (lastDataDir !== null) {
      cleanupTransfers(lastDataDir, { preserveJobIds: activeIds });
    }
  },
});
