/**
 * Shared SQLite row-reading, capacity-checking, JSON-parsing, and serialized KV
 * queue helpers for Harbor stores.
 */
import type Database from "better-sqlite3";

const SQL_IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

export function parseJsonValue(raw: unknown): unknown {
  if (typeof raw !== "string") return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export function parseJsonStringArray(raw: unknown): string[] {
  const parsed = parseJsonValue(raw);
  return Array.isArray(parsed)
    ? parsed.filter((entry): entry is string => typeof entry === "string")
    : [];
}

export function readTableCount(db: Database.Database, table: string): number {
  if (!SQL_IDENTIFIER.test(table)) {
    throw new Error(`Invalid SQLite table name: ${table}`);
  }
  const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as
    | { count: number }
    | undefined;
  return row?.count ?? 0;
}

export function rowExists(stmt: Database.Statement, ...params: unknown[]): boolean {
  return stmt.get(...params) !== undefined;
}

export function ensureInsertCapacity(
  db: Database.Database,
  table: string,
  existsStmt: Database.Statement,
  key: string,
  maxRows: number,
  errorMessage: string,
): void {
  if (!rowExists(existsStmt, key) && readTableCount(db, table) >= maxRows) {
    throw new Error(errorMessage);
  }
}

export function collectValidRows<Row, Out>(
  rows: readonly Row[],
  limit: number,
  decode: (row: Row) => Out | null,
): Out[] {
  const out: Out[] = [];
  for (const row of rows) {
    const parsed = decode(row);
    if (parsed === null) continue;
    out.push(parsed);
    if (out.length === limit) break;
  }
  return out;
}

/** Serializes async read-modify-write KV operations onto one sequential chain. */
export function createSerializedQueue(): <T>(operation: () => Promise<T>) => Promise<T> {
  let queue: Promise<void> = Promise.resolve();
  return <T>(operation: () => Promise<T>): Promise<T> => {
    const run = queue.then(operation, operation);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}
