import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = file => readFileSync(new URL(file, import.meta.url), 'utf8');

test('the camera mounts a single protected player without probing the LAN control panel', () => {
  const page = source('../app/cameras/page.tsx');
  assert.match(page, /<MjpegPlayer/);
  assert.equal(page.match(/<MjpegPlayer/g)?.length, 1);
  assert.doesNotMatch(page, /camera\/panel\/status|stream_url/);
  assert.match(source('../components/MjpegPlayer.tsx'), /fetch\('\/api\/camera\/stream'/);
});

test('the signed camera cookie is requested from the dashboard origin', () => {
  assert.match(source('./api.ts'), /fetch\('\/api\/session', \{\s*method: 'POST'/);
});

test('the video proxy rejects non-video relay responses', () => {
  const route = source('../app/api/camera/stream/route.ts');
  assert.match(route, /!upstream\.ok/);
  assert.match(route, /multipart\\\/x-mixed-replace/);
});

test('a missing camera connection is reported as a setup problem', () => {
  const route = source('../app/api/camera/stream/route.ts');
  assert.doesNotMatch(route, /192\.168\.1\.7/);
  assert.match(route, /503, 'setup'/);
  const player = source('../components/MjpegPlayer.tsx');
  assert.match(player, /Camera setup is incomplete/);
});
