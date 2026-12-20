import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type {
  AuthorityPort,
  ClockPort,
  HashPort,
  LoggerPort,
  SpillPort,
  SpillWriteResult,
} from "../belay-core/ports/index.ts";

/**
 * In-memory one-time seat-nonce registry plus BB spill, authority, clock,
 * hash, and logger port adapters. Plaintext seat tokens never touch SQLite.
 */
export interface SpawnNonceBinding {
  readonly sessionId: string;
  readonly roundId: string;
  readonly seatKey: string;
  readonly fence: number;
}

interface NonceEntry {
  readonly binding: SpawnNonceBinding;
  readonly token: string;
  actorId: string | null;
  configureConsumed: boolean;
}

export interface SpawnNonceRegistry {
  issue(binding: SpawnNonceBinding, token?: string): string;
  bindActor(token: string, actorId: string): void;
  /** Strictly one-time consumption for `bb.agents.configure` seat authorization. */
  consumeConfigureNonce(nonce: string, binding: SpawnNonceBinding): boolean;
  /** Retrieves the in-memory seat token for an active seat actor (never stored in DB). */
  getTokenForActor(actorId: string, roundId: string, seatKey: string): string | null;
  /** Removes token entries after submit, cancel, or failure. */
  revokeSeat(roundId: string, seatKey: string): void;
  revokeToken(token: string): void;
  size(): number;
}

function sameBinding(left: SpawnNonceBinding, right: SpawnNonceBinding): boolean {
  return (
    left.sessionId === right.sessionId &&
    left.roundId === right.roundId &&
    left.seatKey === right.seatKey &&
    left.fence === right.fence
  );
}

export function createSpawnNonceRegistry(maxEntries = 2048): SpawnNonceRegistry {
  const byToken = new Map<string, NonceEntry>();
  const seatKeyIndex = new Map<string, string>();
  const seatKeyOf = (roundId: string, seatKey: string) => `${roundId}\u0000${seatKey}`;

  function removeToken(token: string): void {
    const entry = byToken.get(token);
    if (!entry) return;
    byToken.delete(token);
    const key = seatKeyOf(entry.binding.roundId, entry.binding.seatKey);
    if (seatKeyIndex.get(key) === token) seatKeyIndex.delete(key);
  }

  return {
    issue(binding, provided) {
      const token = provided ?? randomBytes(32).toString("hex");
      const oldToken = seatKeyIndex.get(seatKeyOf(binding.roundId, binding.seatKey));
      if (oldToken) removeToken(oldToken);
      byToken.set(token, {
        binding: { ...binding },
        token,
        actorId: null,
        configureConsumed: false,
      });
      seatKeyIndex.set(seatKeyOf(binding.roundId, binding.seatKey), token);
      while (byToken.size > maxEntries) {
        const oldest = byToken.keys().next().value;
        if (oldest === undefined) break;
        removeToken(oldest);
      }
      return token;
    },
    bindActor(token, actorId) {
      const entry = byToken.get(token);
      if (entry) entry.actorId = actorId;
    },
    consumeConfigureNonce(nonce, binding) {
      const entry = byToken.get(nonce);
      if (!entry || entry.configureConsumed || !sameBinding(entry.binding, binding)) {
        return false;
      }
      entry.configureConsumed = true;
      return true;
    },
    getTokenForActor(actorId, roundId, seatKey) {
      const token = seatKeyIndex.get(seatKeyOf(roundId, seatKey));
      if (!token) return null;
      const entry = byToken.get(token);
      if (!entry) return null;
      if (entry.actorId !== null && entry.actorId !== actorId) return null;
      return entry.token;
    },
    revokeSeat(roundId, seatKey) {
      const token = seatKeyIndex.get(seatKeyOf(roundId, seatKey));
      if (token) removeToken(token);
    },
    revokeToken: removeToken,
    size: () => byToken.size,
  };
}

const DEFAULT_MAX_SPILL_FILES = 40;

function sanitizeSpillName(name: string): string {
  const cleaned = name
    .replace(/[^a-zA-Z0-9._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 80);
  return cleaned.length > 0 ? cleaned : "payload";
}

export function createBbSpillPort(dataDir: string): SpillPort {
  const spillDir = path.join(dataDir, "spills");

  async function pruneOldSpills(maxFiles = DEFAULT_MAX_SPILL_FILES): Promise<number> {
    const keep = Math.max(1, Math.trunc(maxFiles));
    let entries: string[];
    try {
      entries = readdirSync(spillDir);
    } catch {
      return 0;
    }
    const files = entries
      .map((name) => {
        const full = path.join(spillDir, name);
        try {
          const st = statSync(full);
          return st.isFile() ? { full, mtimeMs: st.mtimeMs } : null;
        } catch {
          return null;
        }
      })
      .filter((entry): entry is { full: string; mtimeMs: number } => entry !== null)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    let removed = 0;
    for (const stale of files.slice(keep)) {
      try {
        unlinkSync(stale.full);
        removed += 1;
      } catch {
        /* ignore concurrent removal */
      }
    }
    return removed;
  }

  return {
    async writeSpill(name: string, content: string): Promise<SpillWriteResult> {
      mkdirSync(spillDir, { recursive: true, mode: 0o700 });
      const safeBase = sanitizeSpillName(name);
      const stamp = `${Date.now()}-${randomBytes(4).toString("hex")}`;
      const fileName = `${safeBase}-${stamp}.txt`;
      const finalPath = path.join(spillDir, fileName);
      const tmpPath = path.join(spillDir, `.${fileName}.tmp`);
      const buf = Buffer.from(content, "utf8");
      writeFileSync(tmpPath, buf, { mode: 0o600 });
      try {
        chmodSync(tmpPath, 0o600);
      } catch {
        /* best effort on platforms ignoring chmod */
      }
      renameSync(tmpPath, finalPath);
      await pruneOldSpills(DEFAULT_MAX_SPILL_FILES);
      const preview = content.split(/\r?\n/u).slice(0, 3).join("\n").slice(0, 300);
      return { path: finalPath, bytes: buf.byteLength, preview };
    },
    pruneOldSpills,
  };
}

/** Strictly grants high-authority actions ONLY for verified BB UI RPC callers. */
export function createBbAuthorityPort(): AuthorityPort {
  return {
    async authorize(_action, context) {
      if (context.trustedChannel === true) {
        return {
          granted: true,
          actorKind: "verified_ui",
          actorId: "bb_ui_client",
          challengeDigest: context.scopeDigest,
        };
      }
      return {
        granted: false,
        actorKind: "untrusted_agent",
        reason: "High-authority action requires a verified BB UI client",
      };
    },
  };
}

export function createBbClockPort(): ClockPort {
  return {
    nowMs: () => Date.now(),
    nowIso: () => new Date().toISOString(),
  };
}

export function createBbHashPort(): HashPort {
  return {
    sha256Hex: (value: string) => createHash("sha256").update(value).digest("hex"),
    randomId: (prefix: string) => `${prefix}_${randomBytes(6).toString("hex")}`,
    randomTokenHex: (bytes = 32) => randomBytes(bytes).toString("hex"),
  };
}

export function createBbLoggerPort(bb: BbPluginApi): LoggerPort {
  const write = (
    level: "debug" | "info" | "warn" | "error",
    message: string,
    fields?: Readonly<Record<string, unknown>>,
  ) => {
    const text =
      fields && Object.keys(fields).length > 0 ? `${message} ${JSON.stringify(fields)}` : message;
    try {
      bb.log[level](text);
    } catch {
      /* logging must never break verification */
    }
  };
  return {
    debug: (message, fields) => write("debug", message, fields),
    info: (message, fields) => write("info", message, fields),
    warn: (message, fields) => write("warn", message, fields),
    error: (message, fields) => write("error", message, fields),
  };
}
