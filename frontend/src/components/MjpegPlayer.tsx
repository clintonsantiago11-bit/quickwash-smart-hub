'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

const FRAME_TIMEOUT_MS = 12_000;
const RETRY_MS = 5_000;
const MAX_FRAME_BYTES = 2 * 1024 * 1024;

const messages = {
  connecting: 'Connecting to camera…',
  paused: 'Video paused. Return to this tab to watch.',
  busy: 'Someone else is watching. QuickWash will try again.',
  unauthorized: 'Sign in again to watch the camera.',
  'relay-auth': 'QuickWash could not connect to the camera. Contact your support team.',
  setup: 'Camera setup is incomplete. Ask your support team to connect the camera to QuickWash.',
  unavailable: 'The camera is not responding. Check its power and Wi-Fi. QuickWash will try again.',
  live: 'Live',
};

type State = keyof typeof messages;

function findMarker(bytes: Uint8Array, start: number, marker: number) {
  for (let i = start; i < bytes.length - 1; i++) {
    if (bytes[i] === 0xff && bytes[i + 1] === marker) return i;
  }
  return -1;
}

export default function MjpegPlayer({ alt }: { alt: string }) {
  const [frame, setFrame] = useState<string | null>(null);
  const [state, setState] = useState<State>('connecting');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let stopped = false;
    let active: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let objectUrl: string | null = null;

    function display(url: string | null) {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = url;
      setFrame(url);
    }

    async function play() {
      if (stopped || document.hidden || active) return;
      const connection = new AbortController();
      active = connection;
      let result: State = 'unavailable';
      let deadline: ReturnType<typeof setTimeout> | undefined;
      const armDeadline = () => {
        clearTimeout(deadline);
        deadline = setTimeout(() => connection.abort(), FRAME_TIMEOUT_MS);
      };
      armDeadline();

      try {
        const options = { cache: 'no-store' as const, signal: connection.signal };
        let response = await fetch('/api/camera/stream', options);
        if (response.status === 401) {
          await response.body?.cancel();
          const sessionStatus = await api.refreshCameraSession(connection.signal);
          if (sessionStatus === 401) {
            result = 'unauthorized';
            return;
          }
          if (sessionStatus === 503) result = 'setup';
          if (sessionStatus !== 200) return;
          response = await fetch('/api/camera/stream', options);
        }

        if (!response.ok || !response.body) {
          const cameraState = response.headers.get('X-QuickWash-Camera-State');
          if (response.status === 401) result = 'unauthorized';
          if (cameraState === 'busy' || cameraState === 'relay-auth' || cameraState === 'setup') result = cameraState;
          await response.body?.cancel();
          return;
        }

        const reader = response.body.getReader();
        let buffer = new Uint8Array(0);
        while (!stopped && !connection.signal.aborted) {
          const { done, value } = await reader.read();
          if (done || stopped || connection.signal.aborted) break;
          const joined = new Uint8Array(buffer.length + value.length);
          joined.set(buffer);
          joined.set(value, buffer.length);
          buffer = joined;

          let latest: Uint8Array<ArrayBuffer> | null = null;
          while (buffer.length > 0) {
            const start = findMarker(buffer, 0, 0xd8);
            if (start < 0) {
              buffer = buffer[buffer.length - 1] === 0xff ? buffer.slice(-1) : new Uint8Array(0);
              break;
            }
            const end = findMarker(buffer, start + 2, 0xd9);
            if (end < 0) {
              buffer = buffer.slice(start);
              if (buffer.length > MAX_FRAME_BYTES) throw new Error('Incomplete camera frame');
              break;
            }
            if (end + 2 - start <= MAX_FRAME_BYTES) latest = buffer.slice(start, end + 2);
            buffer = buffer.slice(end + 2);
          }

          if (latest) {
            armDeadline();
            setState('live');
            display(URL.createObjectURL(new Blob([latest], { type: 'image/jpeg' })));
          }
        }
      } catch {
        // A lost connection or a stalled frame will be retried.
      } finally {
        clearTimeout(deadline);
        connection.abort();
        if (active === connection) active = null;
        if (!stopped && !document.hidden) {
          display(null);
          setState(result);
          if (result !== 'unauthorized' && result !== 'setup') timer = setTimeout(() => void play(), RETRY_MS);
        }
      }
    }

    function visibilityChanged() {
      clearTimeout(timer);
      if (document.hidden) {
        active?.abort();
        display(null);
        setState('paused');
      } else {
        setState('connecting');
        void play();
      }
    }

    document.addEventListener('visibilitychange', visibilityChanged);
    void play();
    return () => {
      stopped = true;
      clearTimeout(timer);
      active?.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      document.removeEventListener('visibilitychange', visibilityChanged);
    };
  }, [retry]);

  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden text-center text-white">
      {frame ? (
        /* eslint-disable-next-line @next/next/no-img-element */
        <img src={frame} alt={alt} className="h-full w-full object-contain" />
      ) : (
        <div className="max-w-sm space-y-3 p-4">
          <p role="status" className="text-sm">{messages[state]}</p>
          {state !== 'connecting' && state !== 'paused' && (
            <button type="button" className="min-h-11 rounded-lg border border-white/30 px-4 text-sm hover:bg-white/10" onClick={() => { setState('connecting'); setRetry(value => value + 1); }}>
              Try again
            </button>
          )}
        </div>
      )}
      {frame && <span className="absolute left-3 top-3 rounded bg-black/70 px-2 py-1 text-xs">Live</span>}
    </div>
  );
}
