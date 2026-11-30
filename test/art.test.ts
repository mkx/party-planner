import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
// @ts-ignore browser module without types
import { pick } from '../public/js/art-pick.js';

test('every event gets four different colors and a valid variant', () => {
  for (let i = 0; i < 2000; i++) {
    const id = randomBytes(9).toString('base64url'); // same format as real event ids
    const { colors, variant, flip } = pick(id);
    assert.equal(new Set(colors).size, 4, `colors repeat for ${id}: ${colors}`);
    assert.ok([0, 1, 2].includes(variant), `variant ${variant} for ${id}`);
    assert.equal(typeof flip, 'boolean');
  }
});

test('same event, same picture', () => {
  assert.deepEqual(pick('abc'), pick('abc'));
});
