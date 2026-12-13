export const ATMOSPHERE_MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS atmosphere_kv (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
];
