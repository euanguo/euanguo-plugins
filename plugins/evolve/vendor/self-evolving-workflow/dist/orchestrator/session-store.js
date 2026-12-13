import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { LEGACY_AGENT_MEMORY_DIR, openDb, resolveEvolveStorage, transaction } from '../common.js';
export function orchestratorDbPath(root) {
    return resolveEvolveStorage(root, ['orchestrator.db'], join(resolve(root), LEGACY_AGENT_MEMORY_DIR, 'orchestrator.db'));
}
export class AgentSessionStore {
    db;
    dbPath;
    constructor(rootOrDbPath, options = {}) {
        this.dbPath = options.isFilePath || rootOrDbPath === ':memory:'
            ? rootOrDbPath
            : orchestratorDbPath(rootOrDbPath);
    }
    ensureDb() {
        if (this.db)
            return this.db;
        if (this.dbPath !== ':memory:') {
            mkdirSync(dirname(this.dbPath), { recursive: true });
        }
        const db = openDb(this.dbPath);
        try {
            db.exec([
                'CREATE TABLE IF NOT EXISTS agent_sessions (',
                '  id TEXT PRIMARY KEY,',
                '  provider TEXT NOT NULL,',
                '  status TEXT NOT NULL,',
                '  cwd TEXT NOT NULL,',
                '  body TEXT NOT NULL,',
                '  updated_at TEXT NOT NULL',
                ') STRICT;',
            ].join('\n'));
            this.db = db;
            return db;
        }
        catch (error) {
            db.close();
            throw error;
        }
    }
    withReadDb(fallback, run) {
        if (this.db)
            return run(this.db);
        if (this.dbPath === ':memory:' || !existsSync(this.dbPath))
            return fallback;
        const db = openDb(this.dbPath, true);
        try {
            if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_sessions'").get()) {
                return fallback;
            }
            return run(db);
        }
        finally {
            db.close();
        }
    }
    save(record) {
        const db = this.ensureDb();
        transaction(db, () => {
            db.prepare([
                'INSERT INTO agent_sessions (id, provider, status, cwd, body, updated_at)',
                'VALUES (?, ?, ?, ?, ?, ?)',
                'ON CONFLICT(id) DO UPDATE SET',
                '  provider = excluded.provider,',
                '  status = excluded.status,',
                '  cwd = excluded.cwd,',
                '  body = excluded.body,',
                '  updated_at = excluded.updated_at',
            ].join(' ')).run(record.id, record.provider, record.status, record.cwd, JSON.stringify(record), record.updatedAt);
        });
        return record;
    }
    get(id) {
        return this.withReadDb(undefined, db => {
            const row = db.prepare('SELECT body FROM agent_sessions WHERE id = ?').get(id);
            return row?.body ? JSON.parse(row.body) : undefined;
        });
    }
    list(filter = {}) {
        return this.withReadDb([], db => {
            const clauses = [];
            const params = [];
            if (filter.provider) {
                clauses.push('provider = ?');
                params.push(filter.provider);
            }
            if (filter.status) {
                clauses.push('status = ?');
                params.push(filter.status);
            }
            const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
            const rows = db.prepare(`SELECT body FROM agent_sessions${where} ORDER BY updated_at DESC, id ASC`).all(...params);
            return rows.map(row => JSON.parse(row.body));
        });
    }
    delete(id) {
        if (!this.db && (this.dbPath === ':memory:' || !existsSync(this.dbPath)))
            return false;
        const db = this.ensureDb();
        return transaction(db, () => {
            const result = db.prepare('DELETE FROM agent_sessions WHERE id = ?').run(id);
            return Number(result.changes) > 0;
        });
    }
    close() {
        if (this.db) {
            this.db.close();
            this.db = undefined;
        }
    }
}
