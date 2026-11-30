import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db/db.ts';
import { dailyBackup } from '../src/db/backup.ts';
import { SeriesService } from '../src/domain/service.ts';

test('daily backup: one file per day, readable, keeps the newest 7', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pp-backup-'));
  const db = openDb(join(dir, 'live.db'));
  new SeriesService(db).createSeries({ title: 'Backed up' });
  const bdir = join(dir, 'backups');
  assert.equal(await dailyBackup(db, bdir, new Date('2027-01-10T03:00:00Z')), 'party-2027-01-10.db');
  assert.equal(await dailyBackup(db, bdir, new Date('2027-01-10T23:00:00Z')), null, 'once per day');
  const copy = new DatabaseSync(join(bdir, 'party-2027-01-10.db'));
  assert.equal((copy.prepare('SELECT title FROM series').get() as any).title, 'Backed up');
  copy.close();
  for (let d = 11; d <= 20; d++) await dailyBackup(db, bdir, new Date(`2027-01-${d}T03:00:00Z`));
  const files = readdirSync(bdir).sort();
  assert.equal(files.length, 7);
  assert.equal(files[0], 'party-2027-01-14.db');
  assert.equal(files.at(-1), 'party-2027-01-20.db');
});
