import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshState } from './refresh-state.ts';

test('failed refresh distinguishes unavailable data from retained readings', () => {
  assert.equal(refreshState(null, true), 'unavailable');
  assert.equal(refreshState(1000, true), 'stale');
});

test('initial load and successful refresh have distinct states', () => {
  assert.equal(refreshState(null, false), 'loading');
  assert.equal(refreshState(1000, false), 'current');
});
