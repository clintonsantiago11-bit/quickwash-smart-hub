import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blocksDemoWrite, demoResponse, inDemoMode } from './demo-data.mjs';

test('sample totals agree with the demo transactions and dashboard', () => {
  const { data } = demoResponse('/vending/transactions?page=1');
  const totals = demoResponse('/vending/stats');
  assert.equal(totals.today_collected, data.reduce((amount, item) => amount + item.amount, 0));
  assert.equal(totals.today_transactions, data.length);
  assert.equal(demoResponse('/dashboard/stats').attention.length, demoResponse('/alerts').length);
  assert.ok(data.every(item => item.id.startsWith('DEMO-')));
  assert.equal(demoResponse('/vending/transactions?from=2099-01-01').data.length, 0);
});

test('demo mode never changes sign-in and blocks writes to equipment and alerts', () => {
  assert.equal(inDemoMode(), false);
  assert.equal(demoResponse('/auth/user'), undefined);
  assert.equal(blocksDemoWrite('/auth/logout', 'POST'), false);
  assert.equal(blocksDemoWrite('/devices/esp32_bay_1/command', 'POST'), true);
  assert.equal(blocksDemoWrite('/alerts/900001/resolve', 'PATCH'), true);
  assert.equal(blocksDemoWrite('/settings', 'PUT'), true);
});
