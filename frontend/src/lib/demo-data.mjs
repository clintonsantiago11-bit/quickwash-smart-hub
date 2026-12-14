import { getSampleTanks } from './sample-tanks.mjs';
import { getReadySamplePayments, SAMPLE_CYCLE_PRICES, SAMPLE_PAYMENT_DELAY_MS } from './sample-payments.mjs';

const storageKey = 'quickwash.demo';

export function inDemoMode() {
  if (typeof window === 'undefined') return false;
  try { return window.sessionStorage.getItem(storageKey) === 'true'; }
  catch { return false; }
}

export function toggleDemoMode() {
  try {
    window.sessionStorage.setItem(storageKey, String(!inDemoMode()));
    window.location.reload();
  } catch {
    return false;
  }
  return true;
}

const devices = [
  { id: 'naek_carwash_1', name: 'Wash Timer', type: 'controller', status: 'online' },
  { id: 'esp32_bay_1', name: 'Main Wash Bay', type: 'controller', status: 'online' },
  { id: 'esp32_vending', name: 'Coin Acceptor', type: 'vending', status: 'online' },
  { id: 'esp32_cam_1', name: 'Bay Camera', type: 'camera', status: 'offline' },
];

const alerts = [
  { id: 900001, device: 'Main Wash Bay', type: 'LOW_SOAP', severity: 'warning',
    message: 'Soap Tank A is low. Refill it before the next busy period.', status: 'active', time: '15 minutes ago' },
  { id: 900002, device: 'Bay Camera', type: 'CAMERA_UNAVAILABLE', severity: 'warning',
    message: 'The bay camera is offline. Check its power and Wi-Fi.', status: 'active', time: '35 minutes ago' },
];

const amounts = [50, 30, 20, 50, 30, 50, 20, 30, 50, 20, 50, 30, 50, 50, 20, 30, 50, 20];
const recordingDay = '2026-12-10';
/** @type {[string, string, number][]} */
const sampleSchedule = [
  ['18:00:00', 'Wash', 20], ['18:03:00', 'Soap', 30], ['18:06:00', 'Wash', 20],
  ['18:09:00', 'Dry', 50], ['18:12:00', 'Wash', 20], ['18:16:00', 'Wash', 20], ['18:20:00', 'Wash', 20],
  ['19:13:00', 'Wash', 20], ['19:13:00', 'Soap', 30], ['19:13:00', 'Wash', 20],
  ['19:13:00', 'Wash', 20], ['19:13:00', 'Dry', 50],
];
const scheduledPayments = sampleSchedule.map(([time, cycle, amount], index) => ({
  id: 'TXN-' + (901001 + index), day: recordingDay, time: recordingDay + ' ' + time,
  cycle, amount, method: 'Coin',
})).sort((left, right) => right.time.localeCompare(left.time));

const collected = amounts.reduce((total, amount) => total + amount, 0);
const currency = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' });

/** @param {Date} date */
function shopDay(date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', dateStyle: 'short' }).format(date);
}

/** @param {string} path */
export function demoResponse(path) {
  const [pathname, query] = path.split('?');
  const params = new URLSearchParams(query);
  const now = new Date();
  const recordedAt = now.toISOString();

  const day = shopDay(now);
  const payments = getReadySamplePayments(now.getTime()).map(({ id, cycle, availableAt }) => {
    const paidAt = new Date(availableAt);
    return {
      id, cycle, day: shopDay(paidAt), amount: SAMPLE_CYCLE_PRICES[cycle], method: 'Coin',
      time: paidAt.toLocaleString('en-PH', { timeZone: 'Asia/Manila' }),
      newlyAdded: now.getTime() - availableAt < SAMPLE_PAYMENT_DELAY_MS,
    };
  });
  const otherToday = day === recordingDay ? scheduledPayments.map(row => row.amount) : amounts;
  const todayPayments = [...otherToday, ...payments.filter(row => row.day === day).map(row => row.amount)];
  const todayTotal = todayPayments.reduce((sum, amount) => sum + amount, 0);

  if (pathname === '/devices') {
    return devices.map(device => ({ ...device, ip: null, uptime: device.status === 'online' ? '3h 20m' : '0m',
      lastPing: device.status === 'online' ? 'just now' : '35 minutes ago',
      last_seen: device.status === 'online' ? recordedAt : null }));
  }

  if (pathname === '/alerts') return alerts;

  if (pathname === '/naek/config') return {
    device_id: 'naek_carwash_1', shop_name: 'Sample Wash Bay', lcd_sleep_min: 60,
    credits: 0, total_sales: collected, sync_pending: false,
    last_seen_at: recordedAt, activity_until: null, active_product: null,
    products: ['Water wash', 'Soap wash', 'Dry cycle'].map((name, slot) => ({
      slot, name, rate: [20, 30, 50][slot], duration_seconds: [60, 90, 45][slot],
      pause_enabled: true, sync_pending: false, usage: 6, net: 6 * [20, 30, 50][slot], status: 'OFF',
    })),
  };

  if (pathname.startsWith('/devices/')) {
    const device = devices.find(item => pathname === '/devices/' + item.id);
    if (!device) return null;
    const isBay = device.id === 'esp32_bay_1';
    const [water, soapA, soapB] = getSampleTanks();
    return {
      name: device.name, online: device.status === 'online', last_seen: device.status === 'online' ? recordedAt : null,
      stale_seconds: 90,
      levels: isBay ? { recorded_at: recordedAt, water: water.level, soap_a: soapA.level, soap_b: soapB.level } : null,
      flow: isBay ? { recorded_at: recordedAt, litres_per_minute: 6.2, temperature: 29 } : null,
      thresholds: { water: 20, soap: 20 },
      alerts: alerts.filter(alert => alert.device === device.name).map(alert => ({ ...alert, resolved: false })),
    };
  }

  if (pathname === '/dashboard/stats') {
    return {
      stats: [
        { label: "Today's Revenue", value: currency.format(todayTotal) },
        { label: 'Washes Today', value: String(todayPayments.length) },
        { label: 'Devices Online', value: '3', subValue: '/ 4' },
        { label: 'Active Alerts', value: String(alerts.length) },
      ],
      attention: alerts,
      supplies: getSampleTanks(),
      flow_rate: 6.2, temperature: 29, levels_recorded_at: recordedAt, flow_recorded_at: recordedAt,
    };
  }

  if (pathname === '/vending/stats') return { today_collected: todayTotal, today_transactions: todayPayments.length };

  if (pathname === '/vending/transactions') {
    const cycle = params.get('cycle');
    const from = params.get('from');
    const to = params.get('to');
    const page = Math.max(1, Math.trunc(Number(params.get('page'))) || 1);
    const current = day === recordingDay ? [] : amounts.map((amount, index) => ({
      id: 'TXN-' + (902001 + index), day, amount, method: 'Coin',
      cycle: amount === SAMPLE_CYCLE_PRICES.Wash ? 'Wash' : amount === SAMPLE_CYCLE_PRICES.Soap ? 'Soap' : 'Dry',
      time: new Date(now.getTime() - index * 3 * 60000).toLocaleString('en-PH', { timeZone: 'Asia/Manila' }),
    }));
    const chronological = [...payments, ...current, ...scheduledPayments].sort((a, b) => b.day.localeCompare(a.day));
    const matched = chronological.filter(row => (!from || row.day >= from) && (!to || row.day <= to) && (!cycle || row.cycle === cycle));
    return { data: page === 1 ? matched : [], current_page: page, last_page: 1, total: matched.length, sample: true };
  }

  if (pathname === '/analytics/revenue') {
    const requested = Number(params.get('days')) || 7;
    const days = Math.max(1, Math.min(90, Math.trunc(requested)));
    return Array.from({ length: days }, (_, index) => {
      const age = days - index - 1;
      const washes = age ? 11 + (age * 7 % 17) : todayPayments.length;
      return { day: new Date(now.getTime() - age * 86400000).toLocaleDateString('en-PH', {
        month: 'short', day: 'numeric', timeZone: 'Asia/Manila',
      }), washes, revenue: age ? washes * (25 + age % 5 * 5) : todayTotal };
    });
  }

  if (pathname === '/analytics/peak-hours') {
    return [1, 2, 3, 1, 4, 3, 2, 2].map((volume, index) => ({ hour: (8 + index) + ':00', volume }));
  }

  return undefined;
}

/** @param {string} path @param {string} method */
export function blocksDemoWrite(path, method) {
  return method !== 'GET' && /^\/(?:devices|alerts|vending|naek|settings)(?:\/|\?|$)/.test(path);
}
