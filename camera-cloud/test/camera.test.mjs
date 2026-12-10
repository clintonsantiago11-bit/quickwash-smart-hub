import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { Camera } from '../src/worker.mjs';
import { validViewerToken } from '../src/protocol.mjs';

function fixture() {
  const records = new Map();
  const objects = new Map();
  const storage = {
    get: async key => structuredClone(records.get(key)),
    put: async (key, value) => records.set(key, structuredClone(value)),
    delete: async key => records.delete(key),
    setAlarm: async () => {},
    transaction: async action => action(storage),
  };
  const VIDEO = {
    put: async (key, content) => { objects.set(key, content); return { size: content.byteLength }; },
    head: async key => objects.has(key) ? { size: objects.get(key).byteLength } : null,
    get: async key => objects.has(key) ? { body: objects.get(key) } : null,
    delete: async keys => keys.forEach(key => objects.delete(key)),
  };
  const camera = new Camera({ storage, getWebSockets: () => [] }, {
    CAMERA_ID: 'test-camera', CAMERA_ADMIN_KEY: 'admin-key', CAMERA_DEVICE_KEY: 'device-key', VIDEO,
  });
  function send(path, { method = 'GET', key = 'admin-key', body } = {}) {
    const headers = { Authorization: 'Bearer ' + key };
    if (body instanceof Uint8Array) headers['Content-Length'] = String(body.length);
    return camera.fetch(new Request('https://camera.example' + path, {
      method, headers, body: body instanceof Uint8Array ? body : body && JSON.stringify(body),
    }));
  }
  function part(id, number) {
    return send('/device/recording/' + id + '/part/' + number, {
      key: 'device-key', method: 'PUT', body: Uint8Array.of(12, 34, 56, 78),
    });
  }
  function complete(id, parts) {
    return send('/device/recording/complete', {
      key: 'device-key', method: 'POST', body: { id, parts, seconds: parts * 60, startedAt: 0 },
    });
  }
  return { camera, objects, send, part, complete };
}

test('missing and wrong credentials cannot access recordings or write settings', async () => {
  const { send } = fixture();
  assert.equal((await send('/admin/recording', { key: '' })).status, 401);
  assert.equal((await send('/admin/settings', { method: 'PUT', key: 'device-key', body: { minutes: 60 } })).status, 401);
  assert.equal((await send('/device/status', { method: 'POST', body: {} })).status, 401);
});

test('30-minute default can be changed to an hour, and camera status is reported', async () => {
  const { send } = fixture();
  const status = () => send('/device/status', { key: 'device-key', method: 'POST', body: { card: true, recording: true, pending: true } });
  assert.equal((await (await status()).json()).minutes, 30);
  assert.equal((await send('/admin/settings', { method: 'PUT', body: { minutes: 10 } })).status, 400);
  assert.equal((await send('/admin/settings', { method: 'PUT', body: { minutes: 60 } })).status, 200);
  assert.equal((await (await status()).json()).minutes, 60);
  assert.equal((await (await send('/admin/status')).json()).reachable, true);
});

test('only a verified replacement retires the previous recording', async () => {
  const { camera, objects, send, part, complete } = fixture();
  assert.equal((await part('1', 0)).status, 200);
  assert.equal((await complete('1', 1)).status, 200);
  assert.equal((await part('2', 0)).status, 200);
  assert.equal((await part('2', 0)).status, 200);
  assert.equal((await complete('2', 2)).status, 409);
  assert.equal((await (await send('/admin/recording')).json()).id, '1');
  assert.equal((await send('/admin/recording/1/part/0')).status, 200);
  assert.equal((await part('2', 1)).status, 200);
  assert.equal((await complete('2', 2)).status, 200);
  assert.equal((await complete('2', 2)).status, 200);
  assert.equal((await (await send('/admin/recording')).json()).id, '2');
  assert.equal((await send('/admin/recording/1/part/0')).status, 404);
  await camera.alarm();
  assert.equal(objects.size, 2);
  assert.equal((await complete('1', 1)).status, 409);
});

test('viewer tokens reject expiry and tampering', async () => {
  const now = Date.now();
  const key = 'test-only';
  const prefix = 'qhs.' + (now + 60000);
  const token = prefix + '.' + createHmac('sha256', key).update(prefix).digest('hex');
  assert.equal(await validViewerToken(token, key, now), true);
  assert.equal(await validViewerToken(token, 'wrong', now), false);
  assert.equal(await validViewerToken(token, key, now + 60001), false);
});

test('publishes and serves complete 30-minute and 1-hour recordings', async () => {
  const { camera, objects, send, part, complete } = fixture();
  for (const [id, minutes] of [['1', 30], ['2', 60]]) {
    for (let index = 0; index < minutes; index++) {
      assert.equal((await part(id, index)).status, 200);
    }
    assert.equal((await complete(id, minutes)).status, 200);
    const saved = await (await send('/admin/recording')).json();
    assert.equal(saved.seconds, minutes * 60);
    assert.equal((await send('/admin/recording/' + id + '/part/' + (minutes - 1))).status, 200);
    await camera.alarm();
    assert.equal(objects.size, minutes);
  }
});
