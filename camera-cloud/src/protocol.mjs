export const PART_LIMIT = 8 * 1024 ** 2;
export const FRAME_LIMIT = 64 * 1024;
export const STORAGE_LIMIT = 1024 ** 3;

const encoder = new TextEncoder();

export function validId(id) {
  return /^\d{1,10}$/.test(id) && Number(id) > 0;
}

export function readManifest(value) {
  if (!value || !validId(String(value.id)) || !Number.isInteger(value.parts)
      || value.parts < 1 || value.parts > 60 || !Number.isInteger(value.seconds)
      || value.seconds < 1 || Math.ceil(value.seconds / 60) !== value.parts
      || typeof value.startedAt !== 'number' || !Number.isFinite(value.startedAt)
      || value.startedAt < 0) return null;
  return { id: String(value.id), parts: value.parts, seconds: value.seconds, startedAt: value.startedAt };
}

export async function secureEqual(a, b) {
  if (!a || !b) return false;
  const [left, right] = await Promise.all([a, b].map(value => crypto.subtle.digest('SHA-256', encoder.encode(value))));
  return new Uint8Array(left).reduce((difference, byte, i) => difference | (byte ^ new Uint8Array(right)[i]), 0) === 0;
}

export async function validViewerToken(token, secret, now = Date.now()) {
  const [, expiry, signature] = /^qhs\.(\d+)\.([a-f0-9]{64})$/.exec(token ?? '') ?? [];
  if (!secret || !expiry || Number(expiry) <= now || Number(expiry) > now + 5 * 60_000) return false;
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const bytes = Uint8Array.from(signature.match(/../g), byte => parseInt(byte, 16));
  return crypto.subtle.verify('HMAC', key, bytes, encoder.encode('qhs.' + expiry));
}

export function canPublish(manifest, uploaded, latest) {
  return (!latest || Number(manifest.id) > Number(latest.id))
    && Array.from({ length: manifest.parts }, (_, part) => uploaded[String(part)] > 0).every(Boolean);
}
