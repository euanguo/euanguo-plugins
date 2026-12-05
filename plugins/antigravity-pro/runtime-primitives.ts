import { randomUUID } from "node:crypto";
import {
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export function defaultPluginDataDir(): string {
  return (
    process.env.BB_ANTIGRAVITY_TASK_STATE_DIR?.trim() ||
    join(homedir(), ".bb", "plugin-data", "bb-plugin-antigravity-pro")
  );
}

export function atomicWriteFile(
  filePath: string,
  data: string | Uint8Array,
  { dirMode = 0o700, fileMode = 0o600 }: { dirMode?: number; fileMode?: number } = {},
): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: dirMode });
  const temp = `${filePath}.${randomUUID()}.tmp`;
  const fd = openSync(temp, "wx", fileMode);
  try {
    try {
      writeFileSync(fd, data);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, filePath);
  } finally {
    try {
      unlinkSync(temp);
    } catch {
      /* The rename may have moved the file. */
    }
  }
}

const lockWait = new Int32Array(new SharedArrayBuffer(4));

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

export function withFileLock<T>(
  lockPath: string,
  fn: () => T,
  {
    staleMs = 5_000,
    waitMs = 150,
    dirMode = 0o700,
  }: { staleMs?: number; waitMs?: number; dirMode?: number } = {},
): T {
  mkdirSync(dirname(lockPath), { recursive: true, mode: dirMode });
  const deadline = performance.now() + waitMs;
  let fd: number;
  for (;;) {
    try {
      fd = openSync(lockPath, "wx", 0o600);
      break;
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error("Plugin state is locked");
    try {
      const lock = lstatSync(lockPath);
      if (Date.now() - lock.mtimeMs > staleMs) {
        unlinkSync(lockPath);
        continue;
      }
    } catch (error) {
      if (hasCode(error, "ENOENT")) continue;
      throw error;
    }
    Atomics.wait(lockWait, 0, 0, Math.min(5, remaining));
  }
  try {
    return fn();
  } finally {
    try {
      const held = fstatSync(fd);
      const current = lstatSync(lockPath);
      if (held.dev === current.dev && held.ino === current.ino) {
        unlinkSync(lockPath);
      }
    } catch {
      /* The lock may have been reclaimed. */
    }
    closeSync(fd);
  }
}

export function sanitizeSubprocessEnv(
  env: Record<string, string | undefined> = process.env,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] =>
        entry[0] !== "ELECTRON_RUN_AS_NODE" && typeof entry[1] === "string",
    ),
  );
}

export class BoundedMap<K, V> extends Map<K, V> {
  private readonly maxSize: number;

  constructor(maxSize: number) {
    super();
    if (!Number.isSafeInteger(maxSize) || maxSize < 1) {
      throw new RangeError("BoundedMap maxSize must be a positive safe integer");
    }
    this.maxSize = maxSize;
  }

  touch(key: K): boolean {
    if (!super.has(key)) return false;
    const value = super.get(key) as V;
    super.delete(key);
    super.set(key, value);
    return true;
  }

  override set(key: K, value: V): this {
    super.delete(key);
    super.set(key, value);
    if (this.size > this.maxSize) {
      const oldest = this.keys().next();
      if (!oldest.done) super.delete(oldest.value);
    }
    return this;
  }
}

export class BoundedSet<T> extends Set<T> {
  private readonly maxSize: number;

  constructor(maxSize: number) {
    super();
    if (!Number.isSafeInteger(maxSize) || maxSize < 1) {
      throw new RangeError("BoundedSet maxSize must be a positive safe integer");
    }
    this.maxSize = maxSize;
  }

  override add(value: T): this {
    super.delete(value);
    super.add(value);
    if (this.size > this.maxSize) {
      const oldest = this.values().next();
      if (!oldest.done) super.delete(oldest.value);
    }
    return this;
  }
}
