'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { readRecordingPart, type RecordedFrame } from '@/lib/camera-recording';

const base = '/api/camera/standalone';
type Status = { reachable: boolean; card: boolean | null; recording: boolean; pending: boolean; minutes: 30 | 60 };
type Recording = { id: string; parts: number; seconds: number; startedAt: number };

async function cameraRequest(path: string, options?: RequestInit) {
  const send = () => fetch(base + '/' + path, { cache: 'no-store', ...options });
  let response = await send();
  if (response.status === 401 && await api.refreshCameraSession(options?.signal ?? undefined) === 200) {
    await response.body?.cancel();
    response = await send();
  }
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? 'The camera is unavailable.');
  return response;
}

function Picture({ data, message }: { data?: ArrayBuffer; message: string }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!data) return;
    const image = URL.createObjectURL(new Blob([data], { type: 'image/jpeg' }));
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setUrl(image);
    return () => URL.revokeObjectURL(image);
  }, [data]);
  return <div className="relative grid min-h-56 aspect-video place-items-center rounded-lg bg-black text-white">
    {data && url ? (
      /* eslint-disable-next-line @next/next/no-img-element */
      <img src={url} alt="Video from the vending area" className="absolute h-full w-full object-contain" />
    ) : <p role="status" className="p-4 text-center">{message}</p>}
  </div>;
}

function LiveCamera() {
  const [watching, setWatching] = useState(false);
  const [image, setImage] = useState<ArrayBuffer>();
  const [message, setMessage] = useState('Select Watch live to see the camera.');
  useEffect(() => {
    if (!watching) return;
    const controller = new AbortController();
    let socket: WebSocket | undefined;
    let timeout: ReturnType<typeof setTimeout>;
    let reconnect: ReturnType<typeof setTimeout>;
    function armTimeout() {
      clearTimeout(timeout);
      timeout = setTimeout(() => {
        setImage(undefined);
        setMessage('Camera is not sending video. Check its power and Wi-Fi.');
      }, 12000);
    }
    async function open() {
      try {
        const response = await cameraRequest('live', { signal: controller.signal });
        const { url, token } = await response.json();
        if (controller.signal.aborted) return;
        socket = new WebSocket(url, token);
        socket.binaryType = 'arraybuffer';
        armTimeout();
        socket.onmessage = event => {
          if (!controller.signal.aborted && event.data instanceof ArrayBuffer) {
            setImage(event.data);
            armTimeout();
          }
        };
        socket.onclose = event => {
          if (controller.signal.aborted) return;
          clearTimeout(timeout);
          setImage(undefined);
          if (event.code === 1000) {
            reconnect = setTimeout(() => void open(), 1000);
          } else {
            setWatching(false);
            setMessage(event.code === 4008 ? 'The daily live viewing limit has been reached.' : 'Live video is unavailable. Try again.');
          }
        };
      } catch (error) {
        if (!controller.signal.aborted) {
          setWatching(false);
          setMessage(error instanceof Error ? error.message : 'Live video is unavailable.');
        }
      }
    }
    void open();
    return () => {
      controller.abort();
      clearTimeout(timeout);
      clearTimeout(reconnect);
      socket?.close();
    };
  }, [watching]);
  return <div className="space-y-3">
    <Picture data={image} message={message} />
    <button type="button" className="btn btn-ghost min-h-11" onClick={() => {
      setImage(undefined);
      setMessage(watching ? 'Live viewing stopped.' : 'Connecting to the camera…');
      setWatching(!watching);
    }}>{watching ? 'Stop live view' : 'Watch live'}</button>
  </div>;
}

function RecordingPlayer({ recording }: { recording: Recording }) {
  const [position, setPosition] = useState(0);
  const [loaded, setLoaded] = useState<{ part: number; frames: RecordedFrame[] }>();
  const [playing, setPlaying] = useState(false);
  const [message, setMessage] = useState('Loading recording…');
  const part = Math.min(recording.parts - 1, Math.floor(position / 60000));
  const frames = loaded?.part === part ? loaded.frames : undefined;
  const end = recording.seconds * 1000;

  useEffect(() => {
    const controller = new AbortController();
    cameraRequest('recording/' + recording.id + '/part/' + part, { signal: controller.signal })
      .then(response => response.arrayBuffer()).then(data => {
        if (!controller.signal.aborted) setLoaded({ part, frames: readRecordingPart(data) });
      }).catch(error => {
        if (!controller.signal.aborted) {
          setPlaying(false);
          setMessage(error.message);
        }
      });
    return () => controller.abort();
  }, [recording.id, part]);

  useEffect(() => {
    if (!playing || !frames?.length) return;
    const timer = setInterval(() => setPosition(current => Math.min(end, current + 250)), 250);
    return () => clearInterval(timer);
  }, [playing, frames, end]);

  const withinPart = position - part * 60000;
  const current = frames?.slice().reverse().find(item => item.at <= withinPart) ?? frames?.[0];
  const elapsed = Math.floor(position / 1000);
  return <div className="space-y-3">
    <Picture data={current?.jpeg} message={message} />
    <label className="block text-sm">Position in recording
      <input className="block w-full" type="range" min="0" max={end} step="500"
        value={position} onChange={event => setPosition(Number(event.target.value))} />
    </label>
    <p className="text-sm">{Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')} of {Math.ceil(recording.seconds / 60)} min</p>
    <button type="button" className="btn btn-ghost min-h-11" onClick={() => {
      if (position >= end) { setPosition(0); setPlaying(true); }
      else setPlaying(!playing);
    }}>{playing && position < end ? 'Pause' : 'Play'}</button>
  </div>;
}

export default function StandaloneCamera() {
  const [section, setSection] = useState<'live' | 'recording' | 'wifi'>('live');
  const [status, setStatus] = useState<Status | null>(null);
  const [recording, setRecording] = useState<Recording | null>(null);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      try {
        const responses = await Promise.all(['status', 'recording'].map(path => cameraRequest(path, { signal: controller.signal })));
        const [newStatus, newRecording] = await Promise.all(responses.map(response => response.json()));
        if (!controller.signal.aborted) {
          setStatus(newStatus);
          setRecording(newRecording);
          setError('');
        }
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Could not check the camera.');
      }
    }
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 15000);
    return () => { controller.abort(); clearInterval(timer); };
  }, []);

  async function saveMinutes(minutes: 30 | 60) {
    setSaving(true);
    setFeedback('');
    try {
      await cameraRequest('settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ minutes }) });
      setStatus(current => current ? { ...current, minutes } : current);
      setFeedback('Saved. The new length starts with the next recording.');
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : 'Could not save the recording length.');
    } finally { setSaving(false); }
  }

  return <section className="card space-y-4 p-4 sm:p-6">
    <nav aria-label="Camera options" className="flex flex-wrap gap-2">
      {([['live', 'Live'], ['recording', 'Recordings'], ['wifi', 'Camera Wi-Fi']] as const).map(([id, name]) =>
        <button type="button" key={id} aria-pressed={section === id} className="btn btn-ghost min-h-11"
          onClick={() => setSection(id)}>{name}</button>)}
    </nav>
    {error && <p role="status">{error}</p>}
    {status && <p role="status">{!status.reachable ? 'Camera is offline.' : !status.card ? 'Insert a memory card to start recording.'
      : status.pending ? 'Recording. A saved video is waiting to upload.' : status.recording ? 'Recording now.' : 'Camera is connected.'}</p>}
    {section === 'live' && !error && <LiveCamera />}
    {section === 'recording' && <div className="space-y-4">
      <label className="flex flex-wrap items-center gap-3">Recording length
        <select className="min-h-11 rounded border border-[var(--border)] bg-[var(--bg-elevated)] p-2"
          value={status?.minutes ?? 30} disabled={!status || saving || !!error}
          onChange={event => void saveMinutes(event.target.value === '60' ? 60 : 30)}>
          <option value="30">30 minutes</option><option value="60">1 hour</option>
        </select>
      </label>
      {feedback && <p role="status">{feedback}</p>}
      {recording ? <div className="space-y-3">
        <p>Latest recording{recording.startedAt ? ' · ' + new Date(recording.startedAt).toLocaleString() : ''}</p>
        {selected === recording.id ? <RecordingPlayer key={recording.id} recording={recording} />
          : <button className="btn btn-ghost min-h-11" type="button" onClick={() => setSelected(recording.id)}>Open recording</button>}
      </div> : <p>No recording has been uploaded yet.</p>}
    </div>}
    {section === 'wifi' && <div className="space-y-3">
      <h2 className="font-semibold">Connect the camera to Wi-Fi</h2>
      <ol className="list-decimal space-y-2 pl-6">
        <li>Restart the camera. Its setup network stays available for five minutes.</li>
        <li>On your phone, join the camera setup network using the password supplied with the camera.</li>
        <li>Open camera setup, enter the shop Wi-Fi details, then return to your usual Wi-Fi.</li>
      </ol>
      <a className="btn btn-ghost min-h-11" href="http://192.168.4.1/" target="_blank" rel="noreferrer">Open camera setup</a>
    </div>}
  </section>;
}
