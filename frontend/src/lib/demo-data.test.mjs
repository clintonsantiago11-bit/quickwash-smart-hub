import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blocksDemoWrite, demoResponse, inDemoMode } from './demo-data.mjs';
import { getSampleTanks, sampleTankLevel, startSampleTankRun } from './sample-tanks.mjs';
import { CREDIT_ONLY, getReadySamplePayments, queueSamplePayment } from './sample-payments.mjs';

test('sample totals agree with the demo transactions and dashboard', () => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', dateStyle: 'short' }).format(new Date());
  const { data } = demoResponse('/vending/transactions?from=' + today + '&to=' + today);
  const totals = demoResponse('/vending/stats');
  assert.equal(totals.today_collected, data.reduce((amount, item) => amount + item.amount, 0));
  assert.equal(totals.today_transactions, data.length);
  assert.equal(demoResponse('/dashboard/stats').attention.length, demoResponse('/alerts').length);
  assert.ok(data.every(item => /^TXN-\d{6}$/.test(item.id) && item.amount === 5 && ['Wash', 'Soap', 'Dry'].includes(item.cycle)));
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
  assert.ok(result.data.every(row => row.amount === 5));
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
  assert.equal(sampleTankLevel(76, 0, 0), 71);
  assert.equal(sampleTankLevel(76, 0, 499), 71);
  assert.equal(sampleTankLevel(76, 0, 500), 66);
  assert.equal(sampleTankLevel(76, 0, 7500), 0);
  assert.equal(sampleTankLevel(0, 100, 9000), 95);
  assert.equal(sampleTankLevel(0, 100, 9500), 100);
  assert.equal(sampleTankLevel(98, 100, 500), 100);
});

test('partial tank animations stop at their 25-point target', () => {
  assert.equal(sampleTankLevel(76, 51, 500), 66);
  assert.equal(sampleTankLevel(76, 51, 2500), 51);
  assert.equal(sampleTankLevel(51, 76, 2500), 76);
});

test('cycle and date filters combine for the scheduled transactions', () => {
  const query = '/vending/transactions?from=2026-12-10&to=2026-12-10';
  for (const [cycle, count] of [['Wash', 8], ['Soap', 2], ['Dry', 2]]) {
    const result = demoResponse(query + '&cycle=' + cycle);
    assert.equal(result.total, count);
    assert.ok(result.data.every(row => row.cycle === cycle));
  }
});

test('queued sample payments become available after five seconds and respect the cycle filter', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-14T10:00:00Z') });
  const storage = new Map();
  globalThis.window = {
    sessionStorage: {
      getItem: key => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
    },
  };
  t.after(() => { delete globalThis.window; });

  const before = demoResponse('/vending/stats');
  const bayBefore = demoResponse('/naek/config');
  const coin = queueSamplePayment(CREDIT_ONLY);
  t.mock.timers.tick(4999);
  assert.deepEqual(getReadySamplePayments(Date.now()), { transactions: [], credits: 0 });
  assert.deepEqual(demoResponse('/vending/stats'), before);

  t.mock.timers.tick(1);
  const deposits = demoResponse('/vending/transactions?cycle=Credits+only');
  assert.equal(deposits.total, 1);
  assert.equal(deposits.data[0].id, coin.id);
  assert.equal(deposits.data[0].amount, 5);
  assert.equal(deposits.data[0].newlyAdded, true);
  assert.equal(demoResponse('/naek/config').total_sales, bayBefore.total_sales);
  assert.equal(demoResponse('/naek/config').credits, 5);
  assert.deepEqual(demoResponse('/vending/stats'), {
    today_collected: before.today_collected + 5,
    today_transactions: before.today_transactions + 1,
    available_credit: 5,
  });

  const wash = queueSamplePayment('Wash');
  const soap = queueSamplePayment('Soap');
  const dry = queueSamplePayment('Dry');
  t.mock.timers.tick(5000);
  const settled = getReadySamplePayments(Date.now());
  assert.deepEqual(settled.transactions.map(payment => payment.id), [dry.id, soap.id, wash.id, coin.id]);
  assert.equal(settled.credits, 0);

  const result = demoResponse('/vending/transactions?from=2026-12-14&to=2026-12-14&cycle=Wash');
  assert.equal(result.data[0].id, wash.id);
  assert.equal(result.data[0].method, 'Credit');
  assert.ok(result.data.every(row => row.cycle === 'Wash' && row.amount === 5));
  assert.deepEqual(demoResponse('/vending/stats'), {
    today_collected: before.today_collected + 15,
    today_transactions: before.today_transactions + 4,
    available_credit: 0,
  });
});

test('full tank runs wait five seconds and partial runs start immediately', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);

  function advance(ms) {
    now += ms;
    t.mock.timers.tick(ms);
  }

  const level = index => getSampleTanks()[index].level;
  startSampleTankRun('Soap Tank A', 'drain');
  startSampleTankRun('Soap Tank B', 'refill', 25);
  assert.equal(level(1), 18);
  assert.equal(level(2), 68);

  advance(4999);
  assert.equal(level(1), 18);
  assert.equal(level(2), 88);
  advance(1);
  assert.equal(level(1), 13);
  advance(1500);
  assert.equal(level(1), 0);

  startSampleTankRun('Soap Tank A', 'refill');
  advance(4999);
  assert.equal(level(1), 0);
  advance(1);
  assert.equal(level(1), 5);
  advance(9500);
  assert.equal(level(1), 100);
});
