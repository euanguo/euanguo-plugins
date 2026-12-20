import { mapSession, num, nstr, parseJson, str, type SessionRecord, type SqlRow as Row } from "./store-mappers.ts";

/** Session lineage and frozen-scope hash queries kept apart from the core store. */

export const SESSION_SELECT =
  `SELECT s.*, l.parent_session_id AS lineage_parent_session_id, l.wave_label AS lineage_wave_label, ` +
  `l.scope_globs_json AS lineage_scope_globs_json FROM wh_sessions s ` +
  `LEFT JOIN wh_session_lineage l ON l.session_id = s.id`;

export interface SessionLineageRecord {
  readonly sessionId: string;
  readonly parentSessionId: string | null;
  readonly waveLabel: string | null;
  readonly scopeGlobs: readonly string[];
}

export interface SiblingScopeHashRecord {
  readonly sessionId: string;
  readonly repoPath: string;
  readonly scopeGlobs: readonly string[];
  readonly hashes: Readonly<Record<string, string>>;
  readonly label: string | null;
  readonly updatedAt: number;
}

export interface LineageSqlDatabase {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): { changes: number | bigint };
  };
}

export function createSessionLineageStore(db: LineageSqlDatabase) {
  return {
    putSessionLineage(input: {
      readonly sessionId: string;
      readonly parentSessionId?: string | null | undefined;
      readonly waveLabel?: string | null | undefined;
      readonly scopeGlobs?: readonly string[] | undefined;
    }): void {
      db.prepare(
        `INSERT INTO wh_session_lineage (session_id, parent_session_id, wave_label, scope_globs_json)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           parent_session_id = excluded.parent_session_id,
           wave_label = excluded.wave_label,
           scope_globs_json = excluded.scope_globs_json`,
      ).run(
        input.sessionId,
        input.parentSessionId ?? null,
        input.waveLabel ?? null,
        JSON.stringify(input.scopeGlobs ?? []),
      );
    },
    getSessionLineage(sessionId: string): SessionLineageRecord | null {
      const row = db.prepare(
        `SELECT session_id, parent_session_id, wave_label, scope_globs_json FROM wh_session_lineage WHERE session_id = ?`,
      ).get(sessionId) as Row | undefined;
      if (!row) return null;
      const globs = parseJson<unknown>(row["scope_globs_json"], []);
      return {
        sessionId: str(row, "session_id"),
        parentSessionId: nstr(row, "parent_session_id"),
        waveLabel: nstr(row, "wave_label"),
        scopeGlobs: Array.isArray(globs) ? globs.filter((item): item is string => typeof item === "string") : [],
      };
    },
    listChildSessionsByParent(parentSessionId: string): SessionRecord[] {
      const rows = db.prepare(
        `${SESSION_SELECT} WHERE l.parent_session_id = ? ORDER BY s.updated_at DESC LIMIT 64`,
      ).all(parentSessionId) as Row[];
      return rows.map(mapSession);
    },
    listSessionsByOriginThreads(threadIds: readonly string[]): SessionRecord[] {
      if (threadIds.length === 0) return [];
      const placeholders = threadIds.map(() => "?").join(", ");
      const rows = db.prepare(
        `${SESSION_SELECT} WHERE s.origin_thread_id IN (${placeholders}) ORDER BY s.updated_at DESC LIMIT 100`,
      ).all(...threadIds) as Row[];
      return rows.map(mapSession);
    },
    putSessionScopeHashes(input: {
      readonly sessionId: string;
      readonly repoPath: string;
      readonly hashes: Readonly<Record<string, string>>;
      readonly updatedAt: number;
    }): void {
      db.prepare(
        `INSERT INTO wh_session_scope_hashes (session_id, repo_path, hashes_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           repo_path = excluded.repo_path,
           hashes_json = excluded.hashes_json,
           updated_at = excluded.updated_at`,
      ).run(input.sessionId, input.repoPath, JSON.stringify(input.hashes), input.updatedAt);
    },
    deleteSessionScopeHashes(sessionId: string): void {
      db.prepare(`DELETE FROM wh_session_scope_hashes WHERE session_id = ?`).run(sessionId);
    },
    listActiveSiblingScopeHashes(repoPath: string, excludeSessionId: string): SiblingScopeHashRecord[] {
      const rows = db.prepare(
        `SELECT h.session_id, h.repo_path, h.hashes_json, h.updated_at,
                l.wave_label, l.scope_globs_json, s.title
         FROM wh_session_scope_hashes h
         JOIN wh_session_lineage l ON l.session_id = h.session_id
         JOIN wh_sessions s ON s.id = h.session_id
         WHERE h.repo_path = ? AND h.session_id != ?
           AND s.status IN ('active', 'awaiting_signoff')
         ORDER BY h.updated_at DESC LIMIT 32`,
      ).all(repoPath, excludeSessionId) as Row[];
      const records: SiblingScopeHashRecord[] = [];
      for (const row of rows) {
        const globs = parseJson<unknown>(row["scope_globs_json"], []);
        const scopeGlobs = Array.isArray(globs)
          ? globs.filter((item): item is string => typeof item === "string")
          : [];
        const rawHashes = parseJson<unknown>(row["hashes_json"], {});
        const hashes: Record<string, string> = {};
        if (rawHashes && typeof rawHashes === "object" && !Array.isArray(rawHashes)) {
          for (const [key, value] of Object.entries(rawHashes as Record<string, unknown>)) {
            if (typeof value === "string") hashes[key] = value;
          }
        }
        if (scopeGlobs.length === 0 || Object.keys(hashes).length === 0) continue;
        records.push({
          sessionId: str(row, "session_id"),
          repoPath: str(row, "repo_path"),
          scopeGlobs,
          hashes,
          label: nstr(row, "wave_label") ?? nstr(row, "title"),
          updatedAt: num(row, "updated_at"),
        });
      }
      return records;
    },
  };
}
