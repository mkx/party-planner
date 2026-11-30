import { accessSync, constants, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { openDb } from '../db/db.ts';
import { SeriesService } from '../domain/service.ts';
import { Notifier, webPushSender } from '../notify/notifier.ts';
import { buildApp } from './app.ts';
import { startScheduler } from './scheduler.ts';

const env = process.env;
const dbPath = env.DB_PATH ?? './data/party.db';
if (dbPath !== ':memory:') {
  const dir = dirname(dbPath);
  try {
    mkdirSync(dir, { recursive: true });
    accessSync(dir, constants.W_OK);
  } catch {
    console.error(
      `Data directory ${dir} is not writable for this container user (uid ${process.getuid?.()}). ` +
        `On the host run: sudo chown 1000:1000 <your data folder>, e.g. party-planner/data`,
    );
    process.exit(1);
  }
}

const ownerEmail = env.OWNER_EMAIL;
if (!ownerEmail) console.warn('OWNER_EMAIL is not set: organizer routes are disabled.');

const db = openDb(dbPath);
const svc = new SeriesService(db);

const vapid =
  env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY
    ? { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT ?? `mailto:${ownerEmail ?? 'admin@localhost'}` }
    : null;
if (!vapid) console.warn('VAPID keys not set: push notifications are disabled. Generate them with `npm run vapid`.');

const notifier = new Notifier(db, { send: vapid ? webPushSender(vapid) : null, digestMinutes: Number(env.DIGEST_MINUTES ?? 30) });
const backupDir = env.BACKUP_DIR ?? (dbPath === ':memory:' ? '' : join(dirname(dbPath), 'backups'));
const scheduler = startScheduler({
  svc,
  notifier,
  retentionDays: Number(env.RETENTION_DAYS ?? 90),
  backup: backupDir ? { db, dir: backupDir } : undefined,
});

const app = buildApp({ svc, ownerEmail, logger: true, notifier, vapidPublicKey: vapid?.publicKey, onWrite: () => scheduler.kick() });
await app.listen({ host: '0.0.0.0', port: Number(env.PORT ?? 3000) });

const shutdown = async () => {
  scheduler.stop();
  await app.close();
  db.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
