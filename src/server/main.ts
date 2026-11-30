import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { openDb } from '../db/db.ts';
import { SeriesService } from '../domain/service.ts';
import { buildApp } from './app.ts';

const dbPath = process.env.DB_PATH ?? './data/party.db';
if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });

const ownerEmail = process.env.OWNER_EMAIL;
if (!ownerEmail) console.warn('OWNER_EMAIL is not set: organizer routes are disabled.');

const app = buildApp({ svc: new SeriesService(openDb(dbPath)), ownerEmail, logger: true });
await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 3000) });
