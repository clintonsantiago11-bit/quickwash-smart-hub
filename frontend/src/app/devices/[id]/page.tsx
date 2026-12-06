'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import Header from '@/components/Header';
import { api } from '@/lib/api';
import { usePolling } from '@/lib/usePolling';

type Detail = {
  name: string;
  last_seen: string | null;
  online: boolean;
  stale_seconds: number;
  levels: { recorded_at: string | null; water: number | null; soap_a: number | null; soap_b: number | null } | null;
  flow: { recorded_at: string | null; litres_per_minute: number | null; temperature: number | null } | null;
  thresholds: { water: number; soap: number };
  alerts: { id: number; message: string; severity: string; resolved: boolean }[];
};

function Diagnostics({ id }: { id: string }) {
  const [snapshot, setSnapshot] = useState<{ data: Detail; received: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const refresh = useCallback(async () => {
    try {
      const data: Detail = await api.getDevice(id);
      setSnapshot({ data, received: Date.now() });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh]);
  usePolling(refresh, { everyMs: 15000, jitterMs: 3000 });

  const data = snapshot?.data;
  const supplies = data?.levels ? [
    ['Water', data.levels.water, data.thresholds.water],
    ['Soap A', data.levels.soap_a, data.thresholds.soap],
    ['Soap B', data.levels.soap_b, data.thresholds.soap],
  ] as const : [];
  function timestamp(value?: string | null) {
    if (!value || !snapshot) return 'No reading recorded';
    const stale = snapshot.received - Date.parse(value) > snapshot.data.stale_seconds * 1000;
    return `${stale ? 'Stale reading' : 'Last reading'} · ${new Date(value).toLocaleString()}`;
  }

  return <>
    <Header title={data?.name ?? 'Device diagnostics'} subtitle="Heartbeat, readings, and related incidents" />
    <main className="mx-auto w-full max-w-5xl space-y-4 p-4 md:p-6">
      <Link href="/devices" className="inline-flex min-h-11 items-center underline">All devices</Link>
      {failed && <p role="alert">Could not refresh this device. {data && 'Showing last known information.'} <button className="btn btn-ghost min-h-11 px-4 underline" onClick={refresh}>Retry</button></p>}
      {!failed && !data && <p role="status">Loading diagnostics…</p>}
      {data && <>
        <section className="card space-y-2 p-5">
          <h2 className="text-lg font-semibold">Connection</h2>
          <p>{failed ? 'Current status unavailable' : data.online ? 'Online' : 'Offline'}</p>
          <p className="text-sm text-[var(--text-muted)]">{data.last_seen ? `Last heartbeat ${new Date(data.last_seen).toLocaleString()}` : 'No heartbeat recorded'}</p>
        </section>
        <section className="card space-y-3 p-5">
          <h2 className="text-lg font-semibold">Supply levels</h2>
          <p className="text-sm text-[var(--text-muted)]">{timestamp(data.levels?.recorded_at)}</p>
          <dl className="grid gap-4 sm:grid-cols-3">
            {supplies.map(([label, value, limit]) => <div key={label}>
              <dt>{label}</dt>
              <dd className="text-xl font-semibold">{value == null ? 'Unavailable' : `${value}%`}</dd>
              <dd className="text-sm">Low threshold {limit}%{value != null && value <= limit ? ' · At or below threshold' : ''}</dd>
            </div>)}
          </dl>
          {data.flow && <p className="border-t border-[var(--border)] pt-3 text-sm">Flow {data.flow.litres_per_minute ?? '—'} L/min · Temperature {data.flow.temperature ?? '—'} °C<br />{timestamp(data.flow.recorded_at)}</p>}
        </section>
        <section className="card space-y-2 p-5">
          <h2 className="text-lg font-semibold">Related incidents</h2>
          {data.alerts.length === 0 ? <p>No incidents recorded.</p> : <ul className="divide-y divide-[var(--border)]">
            {data.alerts.map(alert => <li key={alert.id}><Link href={`/alerts#alert-${alert.id}`} className="block min-h-11 py-3 underline">{alert.message} · {alert.resolved ? 'Resolved' : alert.severity}</Link></li>)}
          </ul>}
        </section>
      </>}
    </main>
  </>;
}

export default function DevicePage() {
  const { id } = useParams<{ id: string }>();
  return <Diagnostics key={id} id={id} />;
}
