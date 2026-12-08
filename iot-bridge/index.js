/**
 * QuickWash Smart Hub - IoT Bridge
 * 
 * This server acts as the middleman between the ESP32 hardware (via MQTT),
 * the MySQL database, and the Next.js Frontend (via Socket.IO WebSocket).
 * 
 * Hardware (ESP32) -> MQTT Broker -> [This Bridge] -> Socket.IO -> Browser
 *                                       |-> MySQL
 */

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const mqtt = require('mqtt');
const cors = require('cors');
require('dotenv').config();
const { timingSafeEqual } = require('node:crypto');
const db = require('./db');
const thresholdStore = require('./thresholds-store');

// Configuration
const PORT = process.env.PORT || 3001;
const MQTT_BROKER = process.env.MQTT_BROKER || 'mqtt://broker.hivemq.com';
const MQTT_USERNAME = process.env.MQTT_USERNAME || '';
const MQTT_PASSWORD = process.env.MQTT_PASSWORD || '';
const FACILITY_ID = process.env.FACILITY_ID || 'quickwash_main';
const API_KEY = process.env.BRIDGE_API_KEY || ''; // Fail closed: empty key = no admin access
// Explicit CORS allowlist (comma-separated). Never use '*' in production.
const CORS_ORIGINS = (process.env.CORS_ORIGINS || 'http://localhost:3000,http://127.0.0.1:3000')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

const app = express();
app.use(cors({ origin: CORS_ORIGINS }));
app.use(express.json());

// Track ongoing bay sessions so a wash is logged exactly once on completion
const baySessions = new Map(); // deviceId -> { status, cycleType, startedAt }

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: CORS_ORIGINS, methods: ['GET', 'POST'] }
});

// Simple shared-secret auth for REST admin endpoints. Header-only (never via
// query string, which leaks the key into access logs / URL history). Fails
// closed: if BRIDGE_API_KEY is unset, every request is rejected.
function requireApiKey(req, res, next) {
  const key = req.headers['x-api-key'];
  // timingSafeEqual rather than !==: the comparison is against a shared secret
  // that gates a live camera feed, and a byte-at-a-time timing oracle on a
  // network-reachable endpoint is a real leak. Equal length is checked first
  // because timingSafeEqual throws on a length mismatch.
  if (!API_KEY) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const a = Buffer.from(String(key || ''), 'utf8');
  const b = Buffer.from(API_KEY, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}

// MQTT Client
console.log(`Connecting to MQTT Broker: ${MQTT_BROKER}...`);
// Credentials are passed through when configured. .env.example documented
// MQTT_USERNAME / MQTT_PASSWORD and said to use them for a private broker, but
// nothing ever read them, so following that advice connected to the private
// broker anonymously and failed. Optional rather than required, because the
// public bench broker broker.hivemq.com takes no credentials and this still
// has to run for a demo.
const mqttAuth =
  MQTT_USERNAME && MQTT_PASSWORD
    ? { username: MQTT_USERNAME, password: MQTT_PASSWORD }
    : {};

const mqttClient = mqtt.connect(MQTT_BROKER, {
  clientId: `quickwash_bridge_${Math.random().toString(16).substring(2, 8)}`,
  reconnectPeriod: 5000,
  connectTimeout: 10000,
  ...mqttAuth
});

mqttClient.on('connect', () => {
  console.log('✅ Connected to MQTT Broker');

  // Subscribe to all QuickWash topics for this facility
  const topicFilter = `quickwash/${FACILITY_ID}/#`;
  mqttClient.subscribe(topicFilter, (err) => {
    if (!err) console.log(`📡 Subscribed to topic: ${topicFilter}`);
  });
});

mqttClient.on('reconnect', () => {
  console.log('🔄 Reconnecting to MQTT Broker...');
});

mqttClient.on('error', (err) => {
  console.error('❌ MQTT error:', err.message);
});

mqttClient.on('offline', () => {
  console.warn('⚠️ MQTT Broker went offline');
});

// Handle incoming messages from ESP32 hardware
mqttClient.on('message', async (topic, message) => {
  const payload = message.toString();
  // console.log(`[MQTT] Received: ${topic} → ${payload}`);

  try {
    const data = JSON.parse(payload);

    // Broadcast the message to all connected browsers via Socket.IO
    io.emit('hardware_update', {
      topic,
      data,
      timestamp: new Date().toISOString()
    });

    // Extract details from topic (e.g. quickwash/quickwash_main/sensor/esp32_bay_1/levels)
    const topicParts = topic.split('/');
    const category = topicParts[2]; // status, sensor, alert, command
    const deviceId = topicParts[3]; // esp32_bay_1, esp32_vending, etc.
    const detail = topicParts[4];   // levels, flow_temp, vending

    if (!deviceId) return;

    // Mark the device online whenever we hear from it
    if (category === 'status') {
      await db.ensureDevice(deviceId, data.deviceType || inferDeviceType(topic));
    }

    // Log to Database based on topic category
    if (category === 'sensor' || category === 'vending') {
      if (detail === 'levels') {
        await db.ensureDevice(deviceId, 'controller');
        const levels = {
          water: data.water,
          soap_a: data.soap_a,
          soap_b: data.soap_b,
          wax: data.wax
        };
        await db.logSensorData(deviceId, levels);

        // Compare against the configured low-supply thresholds. This is what
        // makes the settings screen's percentage fields do anything; the
        // levels used to be logged and nothing more.
        const { raised, resolved } = await thresholdStore.checkThresholds(deviceId, levels);
        for (const alert of raised) {
          console.log(`\u26A0 ${deviceId}: ${alert.message} (${alert.severity})`);
        }
        for (const type of resolved) {
          console.log(`\u2713 ${deviceId}: ${type} cleared, level recovered`);
        }
      } else if (detail === 'flow_temp') {
        await db.ensureDevice(deviceId, 'controller');
        await db.logSensorData(deviceId, {
          flow: data.flow_lpm,
          temp: data.temp_c
        });
      } else if (detail === 'vending' || category === 'vending') {
        if (data.event === 'coin_inserted' || data.action === 'coin_drop') {
          await db.logVendingTransaction(deviceId, data.amount);
        }
      }
    } else if (category === 'alert') {
      await db.createAlert(deviceId, data.type || 'SYSTEM_ALERT', data.message || '', data.severity || 'warning');
    } else if (category === 'status') {
      if (data.status === 'error') {
        await db.createAlert(deviceId, 'JAM_ERROR', 'Motor resistance detected on roller assembly', 'critical');
        const session = baySessions.get(deviceId);
        if (session && session.status === 'active') {
          await db.logWashCompletion(deviceId, session.cycleType, session.startedAt, Date.now());
        }
        baySessions.delete(deviceId);
      } else if (data.status === 'available' || data.status === 'active') {
        // Bay is healthy again -> auto-resolve outstanding jam alerts
        await db.resolveAlerts(deviceId, 'JAM_ERROR');

        const session = baySessions.get(deviceId);
        if (data.status === 'active') {
          // Wash just started -> begin tracking it
          if (!session || session.status !== 'active') {
            baySessions.set(deviceId, {
              status: 'active',
              cycleType: data.type || 'standard',
              startedAt: Date.now()
            });
          } else {
            session.cycleType = data.type || session.cycleType;
            baySessions.set(deviceId, session);
          }
        } else if (data.status === 'available' && session && session.status === 'active') {
          // Wash finished -> log completion
          await db.logWashCompletion(deviceId, session.cycleType, session.startedAt, Date.now());
          baySessions.delete(deviceId);
        }
      }
    }

  } catch (e) {
    console.error(`Error parsing MQTT message payload: ${payload}`, e.message);
  }
});

// Infer device type from the topic path so new hardware registers correctly
function inferDeviceType(topic) {
  const t = topic.toLowerCase();
  if (t.includes('cam')) return 'camera';
  if (t.includes('vend')) return 'vending';
  return 'controller';
}

// Handle Socket.IO connections from Browser
// NOTE: Device commands are NOT accepted over this channel. All commands go
// through the authenticated Laravel API (POST /api/devices/{id}/command)
// which publishes to MQTT itself - this avoids an unauthenticated control
// path and double-sending.
io.on('connection', (socket) => {
  console.log(`💻 Browser connected: ${socket.id}`);

  socket.on('disconnect', () => {
    console.log(`💻 Browser disconnected: ${socket.id}`);
  });
});

// Basic health check endpoint
app.get('/health', (req, res) => {
  res.json({ status: 'online', mqtt: mqttClient.connected ? 'connected' : 'disconnected' });
});

/* ---------------------------------------------------------------------------
 * Camera relay.
 *
 * The ESP32-CAM lives on the wash-bay LAN, so neither Vercel nor Render can
 * reach it: the deployed site's own proxy runs in the cloud and gets a
 * connection refused. This process is already on the LAN, so it relays the
 * stream and the dashboard points at the tunnel that exposes this agent.
 *
 * Without a tunnel from this machine to the internet the dashboard still
 * cannot load a frame. /camera/status exists so the UI can say which of the
 * two problems it is, rather than showing an empty box.
 * ------------------------------------------------------------------------- */

const CAMERA_HOST = (process.env.CAMERA_HOST || 'http://192.168.1.7:81').replace(/\/+$/, '');
const CAMERA_STREAM_PATH = process.env.CAMERA_STREAM_PATH || '/stream';
const CAMERA_STREAM_URL = process.env.CAMERA_STREAM_URL || `${CAMERA_HOST}${CAMERA_STREAM_PATH}`;
const CAMERA_TIMEOUT_MS = Number(process.env.CAMERA_TIMEOUT_MS || 6000);

let cameraBusy = null;

// The camera relay is gated, not just the profile endpoints.
//
// DEPLOY.md tells operators to expose this agent with
// `cloudflared tunnel --url http://localhost:3001`. Before this, that left
// /camera/stream open to anyone holding the tunnel URL: a live feed of the wash
// bay, from the internet, with no credential. The ESP32-CAM authenticates
// nothing itself, so this process is the only boundary there is.
//
// Header-only, never a query parameter. A key in the URL lands in access logs,
// browser history and Referer headers, which is exactly why the profile
// endpoints above already refuse to take it that way. The caller is the
// dashboard's server-side proxy, which can hold the key without publishing it.
app.get('/camera/status', requireApiKey, async (req, res) => {
  const url = `${CAMERA_HOST}/`;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(CAMERA_TIMEOUT_MS) });
    res.json({
      reachable: r.ok,
      host: CAMERA_HOST,
      // A relayed stream only reaches the browser if something exposes this
      // agent publicly; the dashboard surfaces this so the cause is visible.
      relayPath: '/camera/stream',
      detail: r.ok ? 'The camera answered on the LAN.' : `The camera answered with HTTP ${r.status}.`,
    });
  } catch (error) {
    res.status(502).json({
      reachable: false,
      host: CAMERA_HOST,
      relayPath: '/camera/stream',
      detail: `No answer from ${CAMERA_HOST}. Check the camera is powered and on this network.`,
    });
  }
});

app.get('/camera/stream', requireApiKey, async (req, res) => {
  // The ESP32-CAM serves one client at a time; a second connection is accepted
  // and never produces frames, which looks like a frozen player.
  if (cameraBusy) {
    return res.status(503).json({ error: 'Camera stream already in use.' });
  }

  const ctrl = new AbortController();
  const release = () => {
    if (cameraBusy === ctrl) cameraBusy = null;
  };
  cameraBusy = ctrl;
  req.on('close', () => {
    ctrl.abort();
    release();
  });

  try {
    const upstream = await fetch(CAMERA_STREAM_URL, {
      signal: ctrl.signal,
      headers: { Connection: 'keep-alive' },
    });

    if (!upstream.ok || !upstream.body) {
      release();
      return res.status(502).json({ error: `Camera stream upstream error: ${upstream.status}` });
    }

    res.writeHead(200, {
      'Content-Type': upstream.headers.get('content-type') || 'multipart/x-mixed-replace; boundary=frame',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
    });

    const reader = upstream.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done || ctrl.signal.aborted) break;
      if (value && value.length) res.write(Buffer.from(value));
    }
    res.end();
  } catch (error) {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Camera unreachable from this agent.' }));
  } finally {
    release();
  }
});

// Profile Endpoints (protected by API key)
app.get('/api/user/profile', requireApiKey, async (req, res) => {
  try {
    const user = await db.getUserById(1);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json(user);
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.post('/api/user/profile', requireApiKey, async (req, res) => {
  try {
    await db.updateUserProfile(1, req.body);
    await db.createAuditLog(req.body.full_name || 'Admin', 'UPDATE_PROFILE', 'User updated their personal details and designation');
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update profile' });
  }
});

server.listen(PORT, () => {
  console.log(`🚀 IoT Bridge running on http://localhost:${PORT}`);
});

// Load the low-supply thresholds once at start, then keep them fresh. Loading
// before MQTT messages start arriving matters: the very first levels message
// should be compared against the configured values rather than the built-in
// defaults, otherwise a bridge started right after a dashboard change would
// use the wrong thresholds until the next refresh.
thresholdStore.loadThresholds().then((t) => {
  console.log(
    `\u{1F6E0} Low-supply thresholds: water ${t.low_water_pct}% · ` +
      `soap ${t.low_soap_pct}% · wax ${t.low_wax_pct}%`
  );
});
thresholdStore.startThresholdRefresh();

// NAEK edge agent: polls the stock NAEK carwash timer page and syncs it
// (config via NAEK_* env vars; set NAEK_ENABLED=false to disable)
if (process.env.NAEK_ENABLED !== 'false') {
  const naekAgent = require('./naek-agent');
  naekAgent.start(io);
}

// Sweep for stale heartbeats every 30s and audit offline transitions
setInterval(async () => {
  try {
    const stale = await db.markStaleDevicesOffline();
    for (const device of stale) {
      await db.createAuditLog('System', 'DEVICE_OFFLINE', `The ${device.name} went offline (stopped responding for over 30 seconds)`);
      console.log(`📴 Device offline (heartbeat timeout): ${device.id}`);
    }
  } catch (error) {
    console.error('[Sweeper Error]', error.message);
  }
}, 30000);