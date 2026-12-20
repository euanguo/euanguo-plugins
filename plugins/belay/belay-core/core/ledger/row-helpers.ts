import type { SqlDatabaseLike } from "../../ports/index.ts";

export type Row = Record<string, unknown>;

export function str(row: Row, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

export function nstr(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" ? value : null;
}

export function num(row: Row, key: string): number {
  const value = row[key];
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return 0;
}

export function nnum(row: Row, key: string): number | null {
  const value = row[key];
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return null;
}

export function parseJsonArray(raw: string): unknown[] {
  if (raw.length === 0) return [];
  const parsed: unknown = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [];
}

export function parseJsonStringArray(raw: string): string[] {
  return parseJsonArray(raw).filter((item): item is string => typeof item === "string");
}

export function parseJsonRecord(raw: string): Record<string, unknown> {
  if (raw.length === 0) return {};
  const parsed: unknown = JSON.parse(raw);
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

const txDepth = new WeakMap<SqlDatabaseLike, number>();

export function runTx<T>(db: SqlDatabaseLike, fn: () => T): T {
  const depth = txDepth.get(db) ?? 0;
  if (depth > 0) {
    const savepoint = `belay_sp_${depth}`;
    txDepth.set(db, depth + 1);
    db.exec(`SAVEPOINT ${savepoint}`);
    try {
      const out = fn();
      db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      return out;
    } catch (error) {
      try {
        db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      } catch {
        /* preserve original error */
      }
      throw error;
    } finally {
      txDepth.set(db, depth);
    }
  }
  txDepth.set(db, 1);
  try {
    if (typeof db.withTx === "function") return db.withTx(fn);
    db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      db.exec("COMMIT");
      return out;
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        /* preserve original error */
      }
      throw error;
    }
  } finally {
    txDepth.delete(db);
  }
}
