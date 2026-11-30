import { backup } from 'node:sqlite';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { DB } from './db.ts';

/**
 * Daily online backup of the SQLite database into `dir` (party-YYYY-MM-DD.db).
 * Keeps the newest `keep` files. Does nothing if today's backup exists.
 */
export async function dailyBackup(db: DB, dir: string, now = new Date(), keep = 7): Promise<string | null> {
  mkdirSync(dir, { recursive: true });
  const name = `party-${now.toISOString().slice(0, 10)}.db`;
  const files = readdirSync(dir).filter((f) => /^party-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
  if (files.includes(name)) return null;
  await backup(db, join(dir, name));
  for (const old of [...files, name].sort().slice(0, -keep)) rmSync(join(dir, old));
  return name;
}
