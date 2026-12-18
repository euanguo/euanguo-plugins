import { mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * One atomic JSON write for every file-backed scope: temp file in the target
 * directory, then rename. A half-written preset or node pack is never readable.
 */
export function writeJsonAtomic(target: string, content: string): void {
  const directory = path.dirname(target);
  mkdirSync(directory, { recursive: true, mode: 0o755 });
  const temporary = path.join(
    directory,
    `.${path.basename(target)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`,
  );
  try {
    writeFileSync(temporary, content, { encoding: "utf8", mode: 0o644 });
    renameSync(temporary, target);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      // already gone
    }
    throw error;
  }
}
