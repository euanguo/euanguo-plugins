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
import {
  cleanupTransfers,
  probeHttpRelay,
  pullChunkHttp,
  pushChunkHttp,
  readChunk,
  writeChunk,
} from "./src/host/transfer-store.ts";
import { createRepoWatcherManager } from "./src/host/watcher.ts";
import {
  createIsolatedWorktree,
  listManagedWorktrees,
  removeIsolatedWorktree,
} from "./src/host/worktree-ops.ts";

const bundleJobs = createBundleJobManager();
const watchers = createRepoWatcherManager();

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

type MutableHostCapabilities = Omit<HostCapabilities, "supportedEncodings"> & {
  supportedEncodings: SupportedEncoding[];
};

let cachedCapabilities: MutableHostCapabilities | null = null;

function probeHostCapabilities(): MutableHostCapabilities {
  if (!cachedCapabilities) {
    cachedCapabilities = {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      supportedEncodings: detectSupportedEncodings(),
      gitVersion: detectGitVersion(),
      maxChunkBytes: DEFAULT_LAN_CHUNK_BYTES,
    };
  }
  return {
    ...cachedCapabilities,
    supportedEncodings: [...cachedCapabilities.supportedEncodings],
  };
}

export default experimental_defineHostEntry({
  contract: gangwayHostContract,
  experimental_signals: gangwayHostSignals,
  handlers: {
    probeCapabilities: () => probeHostCapabilities(),
    scanRepos: (input, context) => scanRepos(input, context.signal),
    inspectRepo: (input, context) => inspectRepo(input, context.signal),
    startBundleJob: (input, context) => bundleJobs.startBundleJob(input, context),
    bundleJobStatus: (input, context) =>
      bundleJobs.bundleJobStatus(context.experimental_paths.dataDir, input),
    readChunk: (input, context) =>
      readChunk(context.experimental_paths.dataDir, input),
    writeChunk: (input, context) =>
      writeChunk(context.experimental_paths.dataDir, input),
    applyBundle: (input, context) =>
      applyBundle(context.experimental_paths.dataDir, input, context.signal),
    collectFileManifest: (input, context) =>
      collectFileManifest(input, context.signal),
    packFileDelta: (input, context) =>
      packFileDelta(context.experimental_paths.dataDir, input, context.signal),
    applyFileDelta: (input, context) =>
      applyFileDelta(context.experimental_paths.dataDir, input, context.signal),
    createIsolatedWorktree: (input, context) =>
      createIsolatedWorktree(
        context.experimental_paths.dataDir,
        input,
        context.signal,
      ),
    removeIsolatedWorktree: (input, context) =>
      removeIsolatedWorktree(
        context.experimental_paths.dataDir,
        input,
        context.signal,
      ),
    listManagedWorktrees: (input, context) =>
      listManagedWorktrees(context.experimental_paths.dataDir, input),
    watchRepo: (input, context) => watchers.watchRepo(input, context),
    unwatchRepo: (input) => watchers.unwatchRepo(input),
    cleanupTransfers: (input, context) => {
      const preserved = [...new Set([...input.preserveJobIds, ...bundleJobs.getActiveJobIds()])];
      return cleanupTransfers(context.experimental_paths.dataDir, { ...input, preserveJobIds: preserved });
    },
    readDiff: (input, context) => readDiff(input, context.signal),
    cloneFromBundle: (input, context) =>
      cloneFromBundle(context.experimental_paths.dataDir, input, context.signal),
    deleteRef: (input, context) => deleteRef(input, context.signal),
    probeHttpRelay: (input, context) => probeHttpRelay(input, context.signal),
    pushChunkHttp: (input, context) =>
      pushChunkHttp(context.experimental_paths.dataDir, input, context.signal),
    pullChunkHttp: (input, context) =>
      pullChunkHttp(context.experimental_paths.dataDir, input, context.signal),
  },
  dispose: async () => {
    await watchers.disposeAll();
    await bundleJobs.disposeAll();
  },
});
