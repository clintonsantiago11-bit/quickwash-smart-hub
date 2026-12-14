import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blocksDemoWrite, demoResponse, inDemoMode } from './demo-data.mjs';
import { sampleTankLevel } from './sample-tanks.mjs';

test('sample totals agree with the demo transactions and dashboard', () => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', dateStyle: 'short' }).format(new Date());
  const { data } = demoResponse('/vending/transactions?from=' + today + '&to=' + today);
  const totals = demoResponse('/vending/stats');
  assert.equal(totals.today_collected, data.reduce((amount, item) => amount + item.amount, 0));
  assert.equal(totals.today_transactions, data.length);
  assert.equal(demoResponse('/dashboard/stats').attention.length, demoResponse('/alerts').length);
  assert.ok(data.every(item => /^TXN-\d{6}$/.test(item.id)));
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

test('December 10 filters return the planned cycle groups at Manila times', () => {
  const result = demoResponse('/vending/transactions?from=2026-12-10&to=2026-12-10');
  assert.equal(result.total, 12);
  assert.equal(result.sample, true);
  assert.equal(new Set(result.data.map(item => item.id)).size, 12);
  assert.ok(result.data.every(item => item.time.startsWith('2026-12-10 ') && /^TXN-\d{6}$/.test(item.id)));
  assert.deepEqual(result.data.filter(item => item.time.endsWith('19:13:00')).map(item => item.cycle),
    ['Wash', 'Soap', 'Wash', 'Wash', 'Dry']);
  const early = result.data.filter(item => / 18:/.test(item.time)).toSorted((a, b) => a.time.localeCompare(b.time));
  assert.deepEqual(early.map(item => item.cycle), ['Wash', 'Soap', 'Wash', 'Dry', 'Wash', 'Wash', 'Wash']);
  assert.equal(early[0].time, '2026-12-10 18:00:00');
  assert.equal(early.at(-1).time, '2026-12-10 18:20:00');
});

test('tank animation advances five points every half-second and ends at empty or full', () => {
  assert.equal(sampleTankLevel(76, 'drain', 0), 71);
  assert.equal(sampleTankLevel(76, 'drain', 499), 71);
  assert.equal(sampleTankLevel(76, 'drain', 500), 66);
  assert.equal(sampleTankLevel(76, 'drain', 7500), 0);
  assert.equal(sampleTankLevel(0, 'refill', 9000), 95);
  assert.equal(sampleTankLevel(0, 'refill', 9500), 100);
  assert.equal(sampleTankLevel(98, 'refill', 500), 100);
});
