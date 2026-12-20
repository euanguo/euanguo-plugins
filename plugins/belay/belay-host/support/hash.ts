import { createHash } from "node:crypto";
import { closeSync, openSync, readSync } from "node:fs";
import { type ArtifactFingerprint, canonicalJson } from "../../belay-core/domain/index.ts";

const FILE_HASH_CHUNK_BYTES = 64 * 1024;

export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

/** Streams a file in fixed 64 KB chunks so large artifacts never spike memory. */
export function hashFileSha256(filePath: string): string {
  const hash = createHash("sha256");
  const fd = openSync(filePath, "r");
  const buf = Buffer.allocUnsafe(FILE_HASH_CHUNK_BYTES);
  try {
    while (true) {
      const bytesRead = readSync(fd, buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

export function hashCanonicalJson(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

export function hashArtifactFingerprint(fp: ArtifactFingerprint): string {
  return hashCanonicalJson(fp);
}
