export type RecordedFrame = { at: number; jpeg: ArrayBuffer };

export function readRecordingPart(data: ArrayBuffer): RecordedFrame[] {
  if (data.byteLength > 8 * 1024 ** 2) throw new Error('Recording could not be played.');
  const view = new DataView(data);
  const frames: RecordedFrame[] = [];
  let offset = 0;
  let previous = -1;
  while (offset < view.byteLength) {
    if (offset + 8 > view.byteLength) throw new Error('Recording could not be played.');
    const at = view.getUint32(offset, true);
    const length = view.getUint32(offset + 4, true);
    offset += 8;
    if (at < previous || at >= 60_000 || length < 4 || length > 64 * 1024 || offset + length > view.byteLength ||
        view.getUint16(offset) !== 0xffd8 || view.getUint16(offset + length - 2) !== 0xffd9) {
      throw new Error('Recording could not be played.');
    }
    frames.push({ at, jpeg: data.slice(offset, offset + length) });
    previous = at;
    offset += length;
  }
  return frames;
}
