import { execFileSync } from "node:child_process";
import zlib from "node:zlib";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { gangwayHostContract, gangwayHostSignals } from "./src/shared/contract.ts";
import { DEFAULT_LAN_CHUNK_BYTES } from "./src/shared/policy-rules.ts";
import type { HostCapabilities, SupportedEncoding } from "./src/shared/types.ts";

function notImplemented(method: string): never {
  throw new Error(`NOT_IMPLEMENTED_YET: host handler "${method}" is scheduled for Wave 2A.`);
}

function detectSupportedEncodings(): SupportedEncoding[] {
  const encodings: SupportedEncoding[] = [];
  const zlibAny = zlib as typeof zlib & {
    zstdCompressSync?: (input: Buffer) => Buffer;
    zstdDecompressSync?: (input: Buffer) => Buffer;
  };
  if (
    typeof zlibAny.zstdCompressSync === "function" &&
    typeof zlibAny.zstdDecompressSync === "function"
  ) {
    try {
      const sample = Buffer.from("gangway-zstd-probe");
      const compressed = zlibAny.zstdCompressSync(sample);
      const restored = zlibAny.zstdDecompressSync(compressed);
      if (sample.equals(restored)) {
        encodings.push("zstd");
      }
    } catch {
      /* fall through to gzip/identity */
    }
  }
  if (typeof zlib.gzipSync === "function" && typeof zlib.gunzipSync === "function") {
    encodings.push("gzip");
  }
  encodings.push("identity");
  return encodings;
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
    probeCapabilities: () => probeHostCapabilities(),
    scanRepos: () => notImplemented("scanRepos"),
    inspectRepo: () => notImplemented("inspectRepo"),
    startBundleJob: () => notImplemented("startBundleJob"),
    bundleJobStatus: () => notImplemented("bundleJobStatus"),
    readChunk: () => notImplemented("readChunk"),
    writeChunk: () => notImplemented("writeChunk"),
    applyBundle: () => notImplemented("applyBundle"),
    collectFileManifest: () => notImplemented("collectFileManifest"),
    packFileDelta: () => notImplemented("packFileDelta"),
    applyFileDelta: () => notImplemented("applyFileDelta"),
    createIsolatedWorktree: () => notImplemented("createIsolatedWorktree"),
    removeIsolatedWorktree: () => notImplemented("removeIsolatedWorktree"),
    listManagedWorktrees: () => notImplemented("listManagedWorktrees"),
    watchRepo: () => notImplemented("watchRepo"),
    unwatchRepo: () => notImplemented("unwatchRepo"),
    cleanupTransfers: () => notImplemented("cleanupTransfers"),
    readDiff: () => notImplemented("readDiff"),
    cloneFromBundle: () => notImplemented("cloneFromBundle"),
    deleteRef: () => notImplemented("deleteRef"),
  },
  dispose: () => {
    /* Wave 2A will release active watchers, jobs, and worker leases here. */
  },
});
