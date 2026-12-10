import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readRecordingPart } from './camera-recording.ts';

test('reads timestamped JPEG frames and rejects truncated footage', () => {
  const frames = new ArrayBuffer(24);
  const view = new DataView(frames);
  for (const [offset, at] of [[0, 0], [12, 500]]) {
    view.setUint32(offset, at, true);
    view.setUint32(offset + 4, 4, true);
    view.setUint16(offset + 8, 0xffd8);
    view.setUint16(offset + 10, 0xffd9);
  }
  assert.deepEqual(readRecordingPart(frames).map(frame => frame.at), [0, 500]);
  assert.throws(() => readRecordingPart(frames.slice(0, -1)), /could not be played/);
});
