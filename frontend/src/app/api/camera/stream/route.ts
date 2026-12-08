export const dynamic = 'force-dynamic';

import { verify, readCookie } from '@/lib/camera-session';

// Vercel terminates a function after maxDuration, and that cap counts time
// spent streaming a response. 300s is the Hobby ceiling (there is no higher
// value available on that plan), so an MJPEG stream is severed every five
// minutes. The player treats that as "stream ended" and reconnects; see
// MjpegPlayer's reconnect logic. Stating it here so the next reader does not go
// looking for a bug that is really the platform's limit.
export const maxDuration = 300;

// Proxies the ESP32-CAM MJPEG stream so the browser only ever talks to
// the app's own origin. This avoids CORS / Brave Shields / Private Network
// Access restrictions when embedding http://<camera-ip>:81/stream directly.
// The camera lives on the wash-bay LAN, so the upstream URL is an env var:
// set CAMERA_STREAM_URL when the frontend runs on the LAN too (cloud hosts
// cannot reach the LAN IP, so the feed stays "offline" there by design).
//
// CAMERA_RELAY_URL is the alternative: the iot-bridge agent reached through a
// tunnel, which is how the stream works from the cloud. The bridge requires
// BRIDGE_API_KEY, because it is the only boundary in front of an ESP32-CAM that
// authenticates nothing itself.
//
// That key is sent from here, server-side, and that is the whole reason this
// indirection exists. The browser must never hold it: a NEXT_PUBLIC_ variable
// is inlined into the bundle and readable by anyone who opens the page, so the
// dashboard fetches this route and never the relay directly. Set CAMERA_STREAM_URL
// explicitly for LAN-only installations that can reach the camera directly.
const CAMERA_RELAY_URL = (process.env.CAMERA_RELAY_URL || '').replace(/\/+$/, '');
const CAMERA_RELAY_KEY = process.env.CAMERA_RELAY_KEY || '';

const CAMERA_STREAM_URL = process.env.CAMERA_STREAM_URL || '';

/** Resolve where the bytes actually come from, and with what credential. */
function upstreamFor(): { target: string; headers: Record<string, string> } {
  if (!CAMERA_RELAY_URL) {
    return { target: CAMERA_STREAM_URL, headers: {} };
  }
  return {
    target: `${CAMERA_RELAY_URL}/camera/stream`,
    headers: { 'x-api-key': CAMERA_RELAY_KEY },
  };
}

type ActiveStream = {
  abort: () => void;
  lastActivity: number;
};

// The ESP32-CAM stream server serves only ONE client at a time (extra
// connections are accepted but never receive data -> "blank" players).
// Track live proxied connections; extra requests fail fast (503) instead.
const activeStreams = new Set<ActiveStream>();

// Reap connections that stopped producing data. When the client vanishes
// without a clean cancel (e.g. client-side navigation between pages), the
// stream stalls but the camera slot would stay held forever. Healthy streams
// push frames continuously, so anything idle for >12s is dead.
const REAP_INTERVAL_MS = 5000;
const IDLE_LIMIT_MS = 12000;
const reaper = setInterval(() => {
  const now = Date.now();
  for (const conn of activeStreams) {
    if (now - conn.lastActivity > IDLE_LIMIT_MS) {
      activeStreams.delete(conn);
      conn.abort();
    }
  }
}, REAP_INTERVAL_MS);
// Don't keep the dev server alive just for the reaper.
if (typeof reaper.unref === 'function') reaper.unref();

export async function GET(request: Request) {
  // The live camera feed is private. The gate is a server-signed session
  // cookie, not a name check: the ESP32-CAM authenticates nothing, so this
  // proxy is the whole boundary once CAMERA_STREAM_URL is reachable from
  // outside the LAN.
  const session = verify(readCookie(request, 'qhs_session'));
  if (!session) {
    return new Response('Unauthorized', { status: 401 });
  }

  const unavailable = (message: string, status: number, state: string) => new Response(message, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-QuickWash-Camera-State': state },
  });

  if (CAMERA_RELAY_URL ? !CAMERA_RELAY_KEY : !CAMERA_STREAM_URL) {
    return unavailable('Camera setup is incomplete.', 503, 'setup');
  }

  if (activeStreams.size >= 1) {
    return unavailable('Another stream client is active.', 503, 'busy');
  }

  // Abort upstream when the browser disconnects (expand/refresh/navigate) or
  // when the camera accepts TCP but never sends headers within 8s.
  const upstreamAbort = new AbortController();
  const onClientDisconnect = () => upstreamAbort.abort();
  request.signal.addEventListener('abort', onClientDisconnect);
  const headerTimeout = setTimeout(() => upstreamAbort.abort(), 8000);

  const conn: ActiveStream = {
    abort: () => upstreamAbort.abort(),
    lastActivity: Date.now(),
  };
  activeStreams.add(conn);

  try {
    const { target, headers } = upstreamFor();
    const upstream = await fetch(target, {
      cache: 'no-store',
      signal: upstreamAbort.signal,
      headers: { Connection: 'keep-alive', ...headers },
    });
    clearTimeout(headerTimeout);

    const contentType = upstream.headers.get('content-type') ?? '';
    if (!upstream.ok || !upstream.body || !/^multipart\/x-mixed-replace(?:\s*;|\s*$)/i.test(contentType)) {
      activeStreams.delete(conn);
      request.signal.removeEventListener('abort', onClientDisconnect);
      upstreamAbort.abort();
      if (CAMERA_RELAY_URL && upstream.status === 503) {
        return unavailable('The camera stream is in use.', 503, 'busy');
      }
      if (CAMERA_RELAY_URL && (upstream.status === 401 || upstream.status === 403)) {
        return unavailable('The camera relay rejected its credentials.', 502, 'relay-auth');
      }
      return unavailable('The camera relay did not return an MJPEG stream.', 502, 'unavailable');
    }

    const reader = upstream.body.getReader();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      activeStreams.delete(conn);
      clearTimeout(headerTimeout);
      request.signal.removeEventListener('abort', onClientDisconnect);
      reader.cancel().catch(() => {});
    };

    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          conn.lastActivity = Date.now();
          if (done) {
            release();
            controller.close();
          } else {
            controller.enqueue(value);
          }
        } catch {
          // Upstream failed or client disconnect aborted the fetch
          release();
          try {
            controller.close();
          } catch {
            /* controller already closed */
          }
        }
      },
      cancel() {
        // Browser dropped the response (img removed, page refresh, tab close):
        // release the camera's single stream slot immediately.
        release();
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        Connection: 'keep-alive',
      },
    });
  } catch {
    activeStreams.delete(conn);
    clearTimeout(headerTimeout);
    request.signal.removeEventListener('abort', onClientDisconnect);
    return unavailable('The camera stream did not respond.', 504, 'unavailable');
  }
}
