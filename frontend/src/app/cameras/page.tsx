'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { inDemoMode } from '@/lib/demo-data.mjs';
import { Maximize2, Settings, X } from 'lucide-react';
import Header from '@/components/Header';
import MjpegPlayer from '@/components/MjpegPlayer';
import StandaloneCamera from '@/components/StandaloneCamera';

const subscribeToDemo = () => () => {};
const demoOnServer = () => false;

export default function CamerasPage() {
  const demo = useSyncExternalStore(subscribeToDemo, inDemoMode, demoOnServer);
  if (demo) return <>
    <Header title="Cameras" />
    <main className="mx-auto w-full max-w-5xl p-4 sm:p-6">
      <p className="card p-5">Camera video is only available with live data.</p>
    </main>
  </>;
  if (process.env.NEXT_PUBLIC_STANDALONE_CAMERA === 'true') {
    return <>
      <Header title="Cameras" subtitle="Watch the vending area" />
      <main className="mx-auto w-full max-w-5xl p-4 sm:p-6"><StandaloneCamera /></main>
    </>;
  }
  return <LegacyCameraPage />;
}

function LegacyCameraPage() {
  const [expanded, setExpanded] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);

  useEffect(() => {
    if (!expanded && !panelOpen) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setExpanded(false);
        setPanelOpen(false);
      }
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [expanded, panelOpen]);

  return <>
    <Header title="Cameras" subtitle="See what is happening in the wash bay" />
    <main className="mx-auto w-full max-w-5xl p-4 sm:p-6">
      <section className={expanded ? 'fixed inset-0 z-50 flex flex-col bg-[#05070a] p-3 sm:p-6' : 'card overflow-hidden'}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-elevated)] px-4 py-3">
          <h2 className="font-semibold">Main Wash Bay</h2>
          <div className="flex gap-2">
            {process.env.NEXT_PUBLIC_CAMERA_CONTROL_URL && !expanded && (
              <button type="button" className="btn btn-ghost min-h-11 gap-2 px-3" onClick={() => setPanelOpen(true)}>
                <Settings size={16} aria-hidden="true" /> Camera settings
              </button>
            )}
            <button type="button" className="btn btn-ghost min-h-11 gap-2 px-3" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? <X size={16} aria-hidden="true" /> : <Maximize2 size={16} aria-hidden="true" />}
              {expanded ? 'Exit full screen' : 'Full screen'}
            </button>
          </div>
        </div>
        <div className={expanded ? 'min-h-0 flex-1 bg-[#05070a]' : 'aspect-video min-h-56 bg-[#05070a]'}>
          {!panelOpen && <MjpegPlayer alt="Live video of the main wash bay" />}
        </div>
      </section>
      {panelOpen && (
        <section aria-label="Camera settings" className="card mt-4 overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3">
            <h2 className="font-semibold">Camera settings</h2>
            <button type="button" className="btn btn-ghost min-h-11 px-3" onClick={() => setPanelOpen(false)}>Close settings</button>
          </div>
          <iframe src="/api/camera/panel" title="Main Wash Bay camera settings" className="h-[70vh] w-full" />
        </section>
      )}
    </main>
  </>;
}
