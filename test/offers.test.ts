import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offerExpiry } from '../src/domain/offers.ts';

const H = 3_600_000;
const now = new Date('2027-01-01T12:00:00Z');
const at = (h: number) => new Date(now.getTime() + h * H);
const hoursUntil = (d: Date) => (d.getTime() - now.getTime()) / H;

test('24h window when the session is far away', () => {
  assert.equal(hoursUntil(offerExpiry(now, at(240))), 24);
});

test('half the remaining time when session is within 48h', () => {
  assert.equal(hoursUntil(offerExpiry(now, at(30))), 15);
});

test('at least 2h', () => {
  assert.equal(hoursUntil(offerExpiry(now, at(3))), 2);
});

test('never past the session start', () => {
  assert.equal(hoursUntil(offerExpiry(now, at(1))), 1);
});

test('custom window per series', () => {
  assert.equal(hoursUntil(offerExpiry(now, at(240), 48)), 48);
  assert.equal(hoursUntil(offerExpiry(now, at(60), 48)), 30);
});
