import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('payment history does not present a device picker, column, or export field', () => {
  const page = readFileSync(new URL('../app/vending/page.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(page, /getDevices\(|filters\.device|row\.device|Device:/);
  assert.match(page, /Export this page/);
});
