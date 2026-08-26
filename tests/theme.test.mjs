// Unit tests for shared helpers compiled into dist/ui/theme.js.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clamp, TRACK_NAMES, TRACK_COLORS, STORAGE_KEY } from '../dist/ui/theme.js';

test('clamp keeps values inside [lo, hi]', () => {
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(-1, 0, 10), 0);
  assert.equal(clamp(11, 0, 10), 10);
});

test('track identity tables stay in sync (5 tracks)', () => {
  assert.equal(TRACK_NAMES.length, TRACK_COLORS.length);
  assert.equal(TRACK_NAMES.length, 5);
  assert.ok(STORAGE_KEY.length > 0);
});
