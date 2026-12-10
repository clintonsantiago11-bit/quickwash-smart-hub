/**
 * QuickWash Smart Hub - NAEK Edge Agent (2-way config sync)
 *
 * Polls the stock NAEK 3-in-1 carwash timer web page (LAN-only device,
 * default http://192.168.4.1 while its hotspot is joined) and syncs BOTH
 * directions with QuickWash:
 *
 *   READ  GET /   -> parse product table (status/usage/net/sales)
 *   WRITE POST /save -> apply dashboard edits to the device (same as pressing
 *                       SAVE SETTINGS; NEVER touches apSSID/apPass or reboot)
 *
 * Two-way reconcile (poll loop, default 5s):
 *   1. Read device page -> snapshot
 *   2. Write observed values back to the DB mirror (naek_config/naek_products)
 *   3. If sync_pending is set (dashboard edit), POST /save with desired values,
 *      clear the flag once the device acks and reports them back.
 *
 * Reconciliation rule: live fields (usage/net/status/sales) ALWAYS come from
 * the device. Editable fields (name/rate/duration/shop/lcd) come from the
 * device UNLESS a dashboard edit is pending, in which case the desired value
 * wins until the push succeeds.
 *
 * Sink adapter (NAEK_SINK env): 'db' (local) | 'api' (cloud ingest).
 * Socket.IO events: naek_update (snapshot+events), naek_config (config mirror).
 * All config via env vars - no hardcoded hosts.
 */

require('dotenv').config();

const db = require('./db');

const NAEK_HOST = (process.env.NAEK_HOST || 'http://192.168.4.1').replace(/\/+$/, '');
const NAEK_DEVICE_ID = process.env.NAEK_DEVICE_ID || 'naek_carwash_1';
const NAEK_DEVICE_NAME = process.env.NAEK_DEVICE_NAME || 'NAEK 3-in-1 Carwash Timer';
const NAEK_POLL_MS = Math.max(5000, parseInt(process.env.NAEK_POLL_MS || '5000', 10));
const NAEK_SINK = (process.env.NAEK_SINK || 'db').toLowerCase();
const NAEK_API_URL = (process.env.NAEK_API_URL || 'http://localhost:8000/api').replace(/\/+$/, '');
// Blank by default, NOT a literal fallback.
//
// This used to fall back to 'quickwash-bridge-key', the same string that
// backend/.env.example shipped as NAEK_INGEST_KEY. Both were published in this
// repository, so a deployment that set neither variable ended up running the
// cloud ingest endpoint with a publicly known key - and that endpoint writes
// directly into vending_transactions and wash_logs.
//
// The API refuses ingest when its own key is blank, so the two sides fail
// closed together: an unset key here means ingest is rejected rather than
// accepted by anyone who read this file.
const NAEK_API_KEY = process.env.NAEK_API_KEY || '';
const FETCH_TIMEOUT_MS = 8000;

let io = null;
let pollTimer = null;
let running = false;
let prev = null;
let consecutiveFailures = 0;
let lastOfflineAudit = 0;
let polling = false;
let latestActivity = null;

function parseNaekPage(html) {
  if (!html || !html.includes('NAEK')) throw new Error('Response does not look like a NAEK page');

  const creditsMatch = html.match(/<b>Credits:<\/b>\s*(\d+)/);
  const shopMatch = html.match(/name="shopName" value="([^"]*)"/);
  const totalMatch = html.match(/TOTAL SALES:<\/th><th>(\d+)<\/th>/);
  const lcdMatch = html.match(/name="lcdSleep" value="(\d+)"/);

  const rowRe = /<tr><td>([^<]+)<\/td><td>(\d+)<\/td><td>(\d+)<\/td><td><span[^>]*>(ON|OFF)<\/span><\/td><td>(\d+)<\/td><td><b>(\d+)<\/b><\/td><\/tr>/g;
  const pauseRe = /name='ppauseEn(\d)'([^>]*)>/g;
  const products = [];
  let m;
  while ((m = rowRe.exec(html)) !== null) {
    // slot is the row's position, which is the device's own stable index for a
    // product. Carried on every product so sale detection can match on it: the
    // operator can rename a product, and a name is not a stable identity.
    products.push({ slot: products.length, name: m[1].trim(), rate: parseInt(m[2], 10), duration: parseInt(m[3], 10), status: m[4], usage: parseInt(m[5], 10), net: parseInt(m[6], 10) });
  }
  const pause = {};
  while ((m = pauseRe.exec(html)) !== null) pause[m[1]] = m[2].includes('checked');
  products.forEach((p, i) => { p.pause = pause[String(i)] ?? true; });
  if (products.length === 0) throw new Error('No product rows found in NAEK page');

  return {
    shopName: shopMatch ? shopMatch[1] : '',
    lcdSleep: lcdMatch ? parseInt(lcdMatch[1], 10) : 60,
    credits: creditsMatch ? parseInt(creditsMatch[1], 10) : 0,
    totalSales: totalMatch ? parseInt(totalMatch[1], 10) : 0,
    products
  };
}

function fetchNaekPage() {
  return fetch(`${NAEK_HOST}/`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status} from ${NAEK_HOST}`); return res.text(); });
}

/**
 * Work out what changed between two readings of the NAEK page.
 *
 * Products are matched BY SLOT, never by name. Matching on name was wrong in
 * two directions, both of which reach the revenue numbers:
 *
 *  - A rename lost the sale. Renaming WASH to PREMIUM and selling one unit in
 *    the same poll produced NO events at all, because the new name was not in
 *    the previous snapshot and the loop `continue`d past it. The coins were
 *    taken and nothing was booked.
 *  - Duplicate names invented a sale. If the device reported two products both
 *    called WASH, the name-keyed map kept the first, so the second appeared to
 *    have jumped by its whole usage count and booked a large phantom sale.
 *
 * Slot is the device's own stable index for a product (0,1,2) and is what the
 * mirror table is keyed on, so it is the only identifier that survives a rename.
 *
 * The amount uses the rate read in the CURRENT snapshot. That is the best
 * available figure: this device exposes a usage counter, not a per-sale price,
 * so a rate change mid-window cannot be attributed exactly. It is worth knowing
 * that revenue for the window is priced at the new rate.
 */
function diffSnapshots(curr, prevSnap) {
  const events = [];

  // Slot is the identity. Fall back to name only when the device omitted the
  // slot, which the stock page always provides.
  const key = (p, index) => (p.slot !== undefined ? `s${p.slot}` : `n${index}`);

  const before = new Map(prevSnap.products.map((p, i) => [key(p, i), p]));

  curr.products.forEach((p, i) => {
    const was = before.get(key(p, i));
    if (!was) return; // A product the previous poll did not report: no baseline, so no delta.

    const delta = p.usage - was.usage;
    if (delta > 0) {
      events.push({ type: 'sale', product: p.name, count: delta, amount: p.rate * delta, durationSeconds: p.duration });
    } else if (delta < 0) {
      events.push({ type: 'sales_reset', product: p.name });
    }
  });

  if (curr.totalSales < prevSnap.totalSales) {
    events.push({ type: 'total_reset', from: prevSnap.totalSales, to: curr.totalSales });
  }

  return events;
}

function nextActivity(events, previous, now = Date.now()) {
  const sale = events.find(event => event.type === 'sale' && event.durationSeconds > 0);
  if (sale) {
    return { product: sale.product, until: now + Math.min(sale.durationSeconds, 3600) * 1000 };
  }
  return previous?.until > now ? previous : null;
}

function matchesDesired(snapshot, desired) {
  return snapshot.shopName === desired.config.shop_name && snapshot.lcdSleep === desired.config.lcd_sleep_min
    && snapshot.products.length === desired.products.length
    && desired.products.every(product => {
      const actual = snapshot.products.find(item => item.slot === product.slot);
      return actual && actual.name === product.name && actual.rate === product.rate
        && actual.duration === product.duration_seconds && actual.pause === Boolean(product.pause_enabled);
    });
}

async function persistEventDb(ev) {
  try {
    if (ev.type === 'sale') {
      const now = new Date();
      const startedAt = new Date(now.getTime() - ev.durationSeconds * ev.count * 1000);
      await db.pool.execute(`INSERT INTO vending_transactions (device_id, amount, payment_method, transaction_time) VALUES (?, ?, 'coin', NOW())`, [NAEK_DEVICE_ID, ev.amount]);
      await db.pool.execute(`INSERT INTO wash_logs (device_id, cycle_type, price, started_at, completed_at, duration_seconds) VALUES (?, ?, ?, ?, ?, ?)`, [NAEK_DEVICE_ID, ev.product.toLowerCase(), ev.amount, startedAt, now, ev.durationSeconds * ev.count]);
      // No NAEK_SALE audit row: the transaction and wash log above already
      // record this sale. sales_reset is kept because resetting a counter has
      // no other record and it matters for revenue integrity.
    } else if (ev.type === 'sales_reset' || ev.type === 'total_reset') {
      await db.createAuditLog('System', 'NAEK_SALES_RESET', `Sales counters were reset on the ${NAEK_DEVICE_NAME}`);
    }
  } catch (error) {
    console.error(`[NAEK] DB write failed for ${ev.type}:`, error.message);
  }
}async function writeSnapshotDb(snapshot) {
  try {
    // Live fields (credits/total_sales/last_seen) always follow the device.
    // Editable fields (shop_name/lcd_sleep_min) only follow the device when
    // no dashboard edit is pending (sync_pending=0).
    await db.pool.execute(
      `INSERT INTO naek_config (device_id, shop_name, lcd_sleep_min, credits, total_sales, activity_until, active_product, last_seen_at, updated_at)
       VALUES (?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? SECOND), ?, NOW(), NOW())
       ON DUPLICATE KEY UPDATE
         credits=VALUES(credits), total_sales=VALUES(total_sales), last_seen_at=NOW(), updated_at=NOW(),
         activity_until=VALUES(activity_until), active_product=VALUES(active_product),
         shop_name=IF(sync_pending=1, shop_name, VALUES(shop_name)),
         lcd_sleep_min=IF(sync_pending=1, lcd_sleep_min, VALUES(lcd_sleep_min))`,
      [NAEK_DEVICE_ID, snapshot.shopName, snapshot.lcdSleep, snapshot.credits, snapshot.totalSales, snapshot.activity?.seconds ?? null, snapshot.activity?.product ?? null]
    );
    for (let slot = 0; slot < snapshot.products.length; slot++) {
      const p = snapshot.products[slot];
      await db.pool.execute(
        `INSERT INTO naek_products (device_id, slot, name, rate, duration_seconds, pause_enabled, \`usage\`, \`net\`, \`status\`, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE
           \`usage\`=VALUES(\`usage\`), \`net\`=VALUES(\`net\`), \`status\`=VALUES(\`status\`), updated_at=NOW(),
           name=IF(sync_pending=1, name, VALUES(name)),
           rate=IF(sync_pending=1, rate, VALUES(rate)),
           duration_seconds=IF(sync_pending=1, duration_seconds, VALUES(duration_seconds)),
           pause_enabled=IF(sync_pending=1, pause_enabled, VALUES(pause_enabled))`,
        [NAEK_DEVICE_ID, slot, p.name, p.rate, p.duration, p.pause ? 1 : 0, p.usage, p.net, p.status]
      );
    }
  } catch (error) {
    console.error('[NAEK] snapshot DB write failed:', error.message);
  }
}

async function hasPendingDb() {
  try {
    const [cfg] = await db.pool.execute('SELECT sync_pending FROM naek_config WHERE device_id = ?', [NAEK_DEVICE_ID]);
    if (cfg.length && cfg[0].sync_pending) return true;
    const [prod] = await db.pool.execute('SELECT 1 FROM naek_products WHERE device_id = ? AND sync_pending = 1 LIMIT 1', [NAEK_DEVICE_ID]);
    return prod.length > 0;
  } catch { return false; }
}

async function readDesiredDb() {
  const [cfg] = await db.pool.execute('SELECT shop_name, lcd_sleep_min FROM naek_config WHERE device_id = ?', [NAEK_DEVICE_ID]);
  const [prods] = await db.pool.execute('SELECT slot, name, rate, duration_seconds, pause_enabled FROM naek_products WHERE device_id = ? ORDER BY slot', [NAEK_DEVICE_ID]);
  return { config: cfg[0] || { shop_name: '', lcd_sleep_min: 60 }, products: prods };
}

async function writeProductValuesToDevice(desired) {
  const form = new FormData();
  form.append('shopName', desired.config.shop_name || '');
  form.append('lcdSleep', String(desired.config.lcd_sleep_min ?? 60));
  for (const p of desired.products) {
    form.append(`pname${p.slot}`, p.name);
    form.append(`pcred${p.slot}`, String(p.rate));
    form.append(`psec${p.slot}`, String(p.duration_seconds));
    if (p.pause_enabled) form.append(`ppauseEn${p.slot}`, 'on');
  }
  // Never send apSSID/apPass (saving them can reboot/renet the device).
  const res = await fetch(`${NAEK_HOST}/save`, { method: 'POST', body: form, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`/save HTTP ${res.status}`);
}

async function clearPendingDb(desired) {
  try {
    await db.pool.execute(
      'UPDATE naek_config SET sync_pending = 0 WHERE device_id = ? AND shop_name = ? AND lcd_sleep_min = ?',
      [NAEK_DEVICE_ID, desired.config.shop_name, desired.config.lcd_sleep_min]
    );
    for (const product of desired.products) {
      await db.pool.execute(
        'UPDATE naek_products SET sync_pending = 0 WHERE device_id = ? AND slot = ? AND name = ? AND rate = ? AND duration_seconds = ? AND pause_enabled = ?',
        [NAEK_DEVICE_ID, product.slot, product.name, product.rate, product.duration_seconds, product.pause_enabled]
      );
    }
  } catch (e) {
    console.error('[NAEK] clear pending failed:', e.message);
  }
}

async function pushSnapshotApi(snapshot, events) {
  try {
    const res = await fetch(`${NAEK_API_URL}/ingest/naek`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': NAEK_API_KEY },
      body: JSON.stringify({ deviceId: NAEK_DEVICE_ID, deviceName: NAEK_DEVICE_NAME, snapshot, events }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
    if (!res.ok) throw new Error(`ingest HTTP ${res.status}`);
    return await res.json();
  } catch (error) {
    console.error('[NAEK] Cloud ingest failed:', error.message);
    return null;
  }
}

async function markDeviceOnline() {
  if (NAEK_SINK !== 'db') return;
  try {
    await db.ensureDevice(NAEK_DEVICE_ID, 'vending');
    await db.pool.execute('UPDATE devices SET name = ? WHERE id = ?', [NAEK_DEVICE_NAME, NAEK_DEVICE_ID]);
  } catch (error) {
    console.error('[NAEK] Heartbeat failed:', error.message);
  }
}

async function markDeviceOffline(reason) {
  consecutiveFailures += 1;
  if (NAEK_SINK !== 'db') return;
  try {
    const [result] = await db.pool.execute("UPDATE devices SET status = 'offline' WHERE id = ? AND status = 'online'", [NAEK_DEVICE_ID]);
    const now = Date.now();
    if (result.affectedRows > 0 && now - lastOfflineAudit > 60000) {
      lastOfflineAudit = now;
      await db.createAuditLog('System', 'DEVICE_OFFLINE', `The ${NAEK_DEVICE_NAME} went offline (${reason})`);
    }
  } catch (error) {
    console.error('[NAEK] Offline marking failed:', error.message);
  }
}function emitConfig(snapshot) {
  if (io) {
    io.emit('naek_config', {
      deviceId: NAEK_DEVICE_ID,
      shopName: snapshot.shopName,
      lcdSleep: snapshot.lcdSleep,
      products: snapshot.products,
      credits: snapshot.credits,
      totalSales: snapshot.totalSales,
      timestamp: new Date().toISOString()
    });
  }
}

async function readAndSync() {
  let html;
  try {
    html = await fetchNaekPage();
  } catch (error) {
    await markDeviceOffline(error.message);
    return;
  }

  let snapshot;
  try {
    snapshot = parseNaekPage(html);
  } catch (error) {
    console.error(`[NAEK] Parse failed: ${error.message}`);
    return;
  }

  if (consecutiveFailures > 0) console.log('[NAEK] Device back online');
  consecutiveFailures = 0;
  await markDeviceOnline();

  // 1) Persist observed state + detect sale/reset events
  const events = prev ? diffSnapshots(snapshot, prev) : [];
  const now = Date.now();
  latestActivity = nextActivity(events, latestActivity, now);
  snapshot.activity = latestActivity ? {
    product: latestActivity.product,
    seconds: Math.ceil((latestActivity.until - now) / 1000),
  } : null;
  let desired = null;
  if (NAEK_SINK === 'db') {
    await writeSnapshotDb(snapshot);
    for (const ev of events) await persistEventDb(ev);
    if (await hasPendingDb()) desired = await readDesiredDb();
  } else {
    const result = await pushSnapshotApi(snapshot, events);
    desired = result?.pending;
  }

  prev = snapshot;

  if (desired?.products.length === 3 && snapshot.products.length === 3 && !snapshot.credits && !snapshot.activity) {
    try {
      await writeProductValuesToDevice(desired);
      if (NAEK_SINK === 'db') {
        const confirmed = parseNaekPage(await fetchNaekPage());
        if (matchesDesired(confirmed, desired)) await clearPendingDb(desired);
      }
      // Cloud pending flags clear when the next poll observes the desired values.
    } catch (error) {
      console.error('[NAEK] Could not sync settings:', error.message);
      if (NAEK_SINK === 'db') {
        await db.createAuditLog('System', 'NAEK_SYNC_ERROR', `Failed to push dashboard config to the ${NAEK_DEVICE_NAME}: ${error.message}`);
      }
    }
  }

  // 3) Emit live updates to browsers
  if (io) {
    io.emit('naek_update', { deviceId: NAEK_DEVICE_ID, snapshot, events, timestamp: new Date().toISOString() });
    emitConfig(snapshot);
  }
}

async function poll() {
  if (polling) return;
  polling = true;
  try {
    await readAndSync();
  } catch (error) {
    console.error('[NAEK] Poll failed:', error.message);
  } finally {
    polling = false;
  }
}

function start(ioServer) {
  // Say so plainly when the cloud sink is configured with no credential, rather
  // than letting every poll fail with a 401 the operator has to decode.
  if (NAEK_SINK === 'api' && !NAEK_API_KEY) {
    console.error(
      '[NAEK] NAEK_SINK=api but NAEK_API_KEY is empty. Every ingest will be ' +
        'rejected by the API. Generate one (openssl rand -hex 24) and set it ' +
        'here and as NAEK_INGEST_KEY on the API.'
    );
  }

  if (running) return;
  running = true;
  io = ioServer || null;
  console.log(`🧼 NAEK agent starting — host=${NAEK_HOST} device=${NAEK_DEVICE_ID} sink=${NAEK_SINK} every=${NAEK_POLL_MS}ms`);
  poll();
  pollTimer = setInterval(poll, NAEK_POLL_MS);
}

function stop() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  running = false;
}

module.exports = { start, stop, poll, parseNaekPage, diffSnapshots, nextActivity, matchesDesired };