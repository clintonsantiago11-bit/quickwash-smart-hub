import { PART_LIMIT, FRAME_LIMIT, STORAGE_LIMIT, validId, readManifest, secureEqual, validViewerToken, canPublish } from './protocol.mjs';

const json = (value, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
const error = (message, status) => json({ error: message }, status);
const utcDay = () => new Date().toISOString().slice(0, 10);
const LIVE_FRAME_ALLOWANCE = 2 * 60 * 60;
const HOUR = 3_600_000;

export default {
  fetch(request, env) {
    return env.CAMERA.get(env.CAMERA.idFromName(env.CAMERA_ID)).fetch(request);
  },
};

export class Camera {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.uploadQueue = Promise.resolve();
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/live') return this.watch(request);

    const device = path.startsWith('/device/');
    const key = device ? this.env.CAMERA_DEVICE_KEY : this.env.CAMERA_ADMIN_KEY;
    if (!await secureEqual(request.headers.get('Authorization'), key && 'Bearer ' + key)) {
      return error('Access denied.', 401);
    }

    const method = request.method;
    if (method === 'POST' && path === '/device/status') return this.deviceStatus(request);
    if (method === 'POST' && path === '/device/frame') return this.frame(request);
    if (method === 'GET' && (path === '/admin/status' || path === '/camera/status')) return this.status();
    if (method === 'PUT' && path === '/admin/settings') {
      const data = await request.json().catch(() => null);
      if (data?.minutes !== 30 && data?.minutes !== 60) return error('Choose 30 minutes or 1 hour.', 400);
      await this.state.storage.put('minutes', data.minutes);
      return json({ minutes: data.minutes });
    }

    if (method === 'GET' && path === '/admin/recording') return json(await this.state.storage.get('latest') ?? null);
    const part = /^\/(device|admin)\/recording\/(\d+)\/part\/(\d+)$/.exec(path);
    if (part && validId(part[2]) && Number(part[3]) < 60) {
      if (method === 'PUT' && part[1] === 'device') return this.serial(() => this.upload(request, part[2], Number(part[3])));
      if (method === 'GET' && part[1] === 'admin') return this.download(part[2], Number(part[3]));
    }
    if (method === 'POST' && path === '/device/recording/complete') {
      const manifest = readManifest(await request.json().catch(() => null));
      return manifest ? this.serial(() => this.publish(manifest)) : error('Invalid recording.', 400);
    }
    return error('Page not found.', 404);
  }

  serial(action) {
    const result = this.uploadQueue.then(action);
    this.uploadQueue = result.catch(() => {});
    return result;
  }

  async deviceStatus(request) {
    const body = await request.json().catch(() => null);
    if (!body || typeof body.card !== 'boolean' || typeof body.recording !== 'boolean'
        || typeof body.pending !== 'boolean') return error('Invalid camera status.', 400);
    await this.state.storage.put('device', { card: body.card, recording: body.recording, pending: body.pending, seenAt: Date.now() });
    const minutes = await this.state.storage.get('minutes') ?? 30;
    return json({ minutes, live: this.state.getWebSockets().length > 0 });
  }

  async status() {
    const device = await this.state.storage.get('device');
    const minutes = await this.state.storage.get('minutes') ?? 30;
    const reachable = !!device && Date.now() - device.seenAt < 45_000;
    return json({ reachable, card: device?.card ?? null, recording: reachable && !!device?.recording,
      pending: reachable && !!device?.pending, seenAt: device?.seenAt ?? null, minutes });
  }

  async watch(request) {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return error('Live connection required.', 426);
    if (request.headers.get('Origin') !== this.env.DASHBOARD_ORIGIN) return error('Access denied.', 403);
    const token = request.headers.get('Sec-WebSocket-Protocol');
    if (!await validViewerToken(token, this.env.CAMERA_ADMIN_KEY)) return error('Access denied.', 401);
    const daily = await this.state.storage.get('liveDay');
    const limitReached = daily?.day === utcDay() && daily.frames >= LIVE_FRAME_ALLOWANCE;
    const [client, server] = Object.values(new WebSocketPair());
    this.state.acceptWebSocket(server);
    server.serializeAttachment({ until: Number(token.split('.')[1]) });
    if (limitReached) server.close(4008, 'Daily live viewing limit reached.');
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': token } });
  }

  async frame(request) {
    const viewers = this.state.getWebSockets().filter(socket => {
      if (socket.deserializeAttachment()?.until > Date.now()) return true;
      socket.close(1000, 'Please reconnect.');
      return false;
    });
    if (!viewers.length) return json({ live: false });
    const length = Number(request.headers.get('Content-Length'));
    if (!Number.isInteger(length) || length < 4 || length > FRAME_LIMIT) return error('Invalid frame.', 400);
    const data = await request.arrayBuffer();
    const bytes = new Uint8Array(data);
    if (bytes.length !== length || bytes[0] !== 255 || bytes[1] !== 216
        || bytes.at(-2) !== 255 || bytes.at(-1) !== 217) return error('Invalid frame.', 400);
    const allowed = await this.state.storage.transaction(async txn => {
      let usage = await txn.get('liveDay');
      if (usage?.day !== utcDay()) usage = { day: utcDay(), frames: 0, lastFrame: 0 };
      if (usage.frames >= LIVE_FRAME_ALLOWANCE) return false;
      if (Date.now() - (usage.lastFrame ?? 0) < 400) return null;
      await txn.put('liveDay', { ...usage, frames: usage.frames + 1, lastFrame: Date.now() });
      return true;
    });
    if (allowed === false) {
      for (const socket of viewers) socket.close(4008, 'Daily live viewing limit reached.');
      return json({ live: false });
    }
    if (allowed === null) return json({ live: true });
    for (const socket of viewers) {
      try { socket.send(data); } catch { socket.close(); }
    }
    return json({ live: true });
  }

  async upload(request, id, part) {
    const length = Number(request.headers.get('Content-Length'));
    if (!Number.isInteger(length) || length < 1 || length > PART_LIMIT || !request.body) {
      return error('Recording part is too large or empty.', 413);
    }
    const latest = await this.state.storage.get('latest');
    if (latest && Number(id) <= Number(latest.id)) return json({ saved: true, obsolete: true });
    let pending = await this.state.storage.get('pending');
    if (pending && pending.id !== id) {
      if (Number(id) < Number(pending.id)) return error('A newer recording is uploading.', 409);
      await this.remove(pending);
      pending = null;
    }
    pending ??= { id, sizes: {}, verified: {}, time: Date.now() };
    if (pending.verified?.[part] === length) {
      return json({ saved: true });
    }
    const storedBytes = item => Object.values(item?.sizes ?? {}).reduce((sum, size) => sum + size, 0);
    const retired = await this.state.storage.get('retired');
    if (storedBytes(latest) + storedBytes(retired) + storedBytes(pending) - (pending.sizes[part] ?? 0) + length > STORAGE_LIMIT) {
      return error('Video storage is full.', 507);
    }
    pending.verified ??= {};
    delete pending.verified[part];
    pending.sizes[part] = length;
    pending.time = Date.now();
    await this.state.storage.put('pending', pending);
    await this.state.storage.setAlarm(Date.now() + HOUR);
    const data = await request.arrayBuffer();
    if (data.byteLength !== length) return error('Recording part size did not match.', 400);
    const stored = await this.env.VIDEO.put(this.key(id, part), data);
    if (stored?.size !== length) return error('Recording part could not be verified.', 502);
    pending.verified[part] = stored.size;
    await this.state.storage.put('pending', pending);
    return json({ saved: true });
  }

  async publish(manifest) {
    const latest = await this.state.storage.get('latest');
    if (latest?.id === manifest.id) return json({ saved: true });
    const pending = await this.state.storage.get('pending');
    if (pending?.id !== manifest.id || !canPublish(manifest, pending.verified ?? {}, latest)) return error('Recording is incomplete.', 409);
    const retired = await this.state.storage.get('retired');
    if (retired) await this.remove(retired);
    await this.state.storage.transaction(async txn => {
      await txn.put('latest', { ...manifest, sizes: pending.sizes });
      await txn.delete('pending');
      if (latest) await txn.put('retired', latest);
      else await txn.delete('retired');
    });
    await this.state.storage.setAlarm(Date.now() + 1000);
    return json({ saved: true });
  }

  async download(id, part) {
    const latest = await this.state.storage.get('latest');
    if (latest?.id !== id || part >= latest.parts) return error('This recording has been replaced.', 404);
    const object = await this.env.VIDEO.get(this.key(id, part));
    return object ? new Response(object.body, { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'private, no-store' } })
      : error('Recording part unavailable.', 404);
  }

  key(id, part) { return this.env.CAMERA_ID + '/' + id + '/' + part; }

  async remove(item) {
    const keys = Object.keys(item.sizes).map(part => this.key(item.id, part));
    if (keys.length) await this.env.VIDEO.delete(keys);
  }

  async alarm() {
    await this.serial(async () => {
      const retired = await this.state.storage.get('retired');
      if (retired) {
        await this.remove(retired);
        await this.state.storage.delete('retired');
      }
      const pending = await this.state.storage.get('pending');
      if (pending && Date.now() - pending.time >= 24 * HOUR) {
        await this.remove(pending);
        await this.state.storage.delete('pending');
      } else if (pending) {
        await this.state.storage.setAlarm(pending.time + 24 * HOUR);
      }
    });
  }

  webSocketMessage(socket) { socket.close(1008, 'Viewer connection is read-only.'); }
  webSocketClose(socket) { try { socket.close(); } catch { /* Already closed */ } }
}
