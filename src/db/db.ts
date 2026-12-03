import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

export type DB = DatabaseSync;

export function openDb(path = ':memory:'): DB {
  const db = new DatabaseSync(path);
  db.exec(schema);
  migrate(db);
  return db;
}

/**
 * Upgrades for databases created by an older version. New tables come from schema.sql
 * (CREATE TABLE IF NOT EXISTS); new columns of existing tables are added here.
 */
function migrate(db: DB): void {
  const addColumn = (table: string, column: string, type: string) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  };
  addColumn('session', 'final_at', 'TEXT');
  addColumn('series', 'join_plus_secret', 'TEXT');
  addColumn('guest', 'plus_one', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('guest', 'companion_of', 'TEXT REFERENCES guest(id) ON DELETE CASCADE');
  addColumn('guest', 'alone_ok', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('series', 'location_address', "TEXT NOT NULL DEFAULT ''");
  addColumn('series', 'location_notes', "TEXT NOT NULL DEFAULT ''");
  addColumn('guest', 'link_id', 'TEXT REFERENCES join_link(id)');
}

/** Run fn inside a transaction (re-entrant: nested calls join the outer one). */
const depth = new WeakMap<DB, number>();
export function tx<T>(db: DB, fn: () => T): T {
  const d = depth.get(db) ?? 0;
  if (d > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  depth.set(db, 1);
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    depth.set(db, 0);
  }
}
