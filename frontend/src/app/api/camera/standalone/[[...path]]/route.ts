import { createHmac } from 'node:crypto';
import { readCookie, verify } from '@/lib/camera-session';

export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ path?: string[] }> };

async function handle(request: Request, context: Context) {
  const session = verify(readCookie(request, 'qhs_session'));
  if (!session) return Response.json({ error: 'Sign in again to use the camera.' }, { status: 401 });
  if (session.role !== 'admin') return Response.json({ error: 'Only admins can use this camera.' }, { status: 403 });
  const url = process.env.CAMERA_CLOUD_URL?.trim().replace(/\/+$/, '');
  const key = process.env.CAMERA_CLOUD_ADMIN_KEY;
  const headers = { 'Cache-Control': 'private, no-store' };
  if (!url || !key) return Response.json({ error: 'Camera setup is incomplete.' }, { status: 503, headers });
  const { path } = await context.params;
  const action = path?.join('/') ?? 'status';
  const method = request.method;
  if (method === 'GET' && action === 'live') {
    const prefix = 'qhs.' + Math.min(Date.now() + 4 * 60_000, session.exp * 1000);
    const token = prefix + '.' + createHmac('sha256', key).update(prefix).digest('hex');
    return Response.json({ url: url.replace(/^http/, 'ws') + '/live', token }, { headers });
  }
  let body: string | undefined;
  if (method === 'PUT' && action === 'settings') {
    const origin = request.headers.get('origin');
    const requestUrl = new URL(request.url);
    const host = request.headers.get('host') ?? requestUrl.host;
    const protocol = request.headers.get('x-forwarded-proto') === 'https' ? 'https:' : requestUrl.protocol;
    if (origin !== protocol + '//' + host || request.headers.get('sec-fetch-site') === 'cross-site') {
      return Response.json({ error: 'Open QuickWash to change camera settings.' }, { status: 403, headers });
    }
    const data = await request.json().catch(() => null);
    if (data?.minutes !== 30 && data?.minutes !== 60) return Response.json({ error: 'Choose 30 minutes or 1 hour.' }, { status: 400, headers });
    body = JSON.stringify({ minutes: data.minutes });
  } else if (method !== 'GET' || !/^(?:status|recording|recording\/[1-9]\d{0,9}\/part\/\d{1,2})$/.test(action)) {
    return Response.json({ error: 'Camera page unavailable.' }, { status: 404, headers });
  }
  try {
    const upstream = await fetch(url + '/admin/' + action, {
      method, body, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    });
    return new Response(upstream.body, { status: upstream.status,
      headers: { ...headers, 'Content-Type': upstream.headers.get('Content-Type') ?? 'application/octet-stream' } });
  } catch {
    return Response.json({ error: 'Could not connect to the camera service.' }, { status: 502, headers });
  }
}

export const GET = handle;
export const PUT = handle;
