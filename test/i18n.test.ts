import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const dir = new URL('../public/i18n/', import.meta.url);
const load = async (lang: string) => (await import(new URL(`${lang}.js`, dir).href)).default as Record<string, string>;
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test('every language has every English key with the same placeholders', async () => {
  const en = await load('en');
  for (const lang of ['de', 'gsw', 'fr', 'it']) {
    const d = await load(lang);
    for (const [k, v] of Object.entries(en)) {
      assert.ok(k in d, `${lang} missing ${k}`);
      assert.deepEqual(placeholders(d[k]!), placeholders(v), `${lang} ${k} placeholders`);
    }
    for (const k of Object.keys(d)) assert.ok(k in en, `${lang} has unknown key ${k}`);
  }
});

test('German texts use Swiss spelling (no ß)', async () => {
  for (const lang of ['de', 'gsw']) for (const v of Object.values(await load(lang))) assert.ok(!v.includes('ß'), v);
});

test('every key used in the frontend exists in English', async () => {
  const en = await load('en');
  const files: string[] = [];
  const walk = (d: URL) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(new URL(e.name + '/', d));
      else if (e.name.endsWith('.js')) files.push(readFileSync(new URL(e.name, d), 'utf8'));
    }
  };
  walk(new URL('../public/js/', import.meta.url));
  const used = new Set(files.flatMap((f) => [...f.matchAll(/\bt\('([a-z]+\.[a-zA-Z.]+)'/g)].map((m) => m[1]!)));
  for (const s of ['preferences', 'review', 'open', 'finished']) used.add(`status.${s}`);
  for (const e of ['not_found', 'forbidden', 'invalid', 'closed', 'expired', 'network', 'login', 'internal', 'not_configured', 'push_denied', 'push_failed']) used.add(`err.${e}`);
  for (const c of ['picked', 'waitlist', 'seat']) for (const k of ['title', 'text']) used.add(`nudge.${c}.${k}`);
  used.add('home.asGuest');
  used.add('home.asCohost');
  for (const k of used) assert.ok(k in en, `missing English text for ${k}`);
});
