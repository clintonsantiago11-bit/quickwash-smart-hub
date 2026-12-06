import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recordIdleNotice, consumeIdleNotice } from './idle.ts';

function memoryStorage() {
  const entries = new Map();
  return {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  };
}

test('a normal visit starts without an idle notice', () => {
  assert.equal(consumeIdleNotice(memoryStorage()), false);
});

test('a recorded idle notice is shown only once and only in its own tab', () => {
  const tab = memoryStorage();
  recordIdleNotice(tab);
  assert.equal(consumeIdleNotice(memoryStorage()), false);
  assert.equal(consumeIdleNotice(tab), true);
  assert.equal(consumeIdleNotice(tab), false);
});
