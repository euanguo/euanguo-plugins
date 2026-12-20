/**
 * Driver-agnostic synchronous SQLite interface.
 * `src/core/` MUST depend only on this interface — never `better-sqlite3` or `node:sqlite`.
 */
export interface SqlRunResult {
  readonly changes: number | bigint;
  readonly lastInsertRowid?: number | bigint;
}

export interface SqlStatementLike {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): SqlRunResult;
}

export interface SqlDatabaseLike {
  prepare(sql: string): SqlStatementLike;
  exec(sql: string): void;
  /** Optional transaction wrapper (local adapter runs `BEGIN IMMEDIATE`). */
  withTx?<T>(fn: () => T): T;
}
