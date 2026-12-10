'use client';

import Header from '@/components/Header';
import NaekLiveCard from '@/components/NaekLiveCard';
import NaekConfigCard from '@/components/NaekConfigCard';
import { Clock, Droplets, Save, Timer, Wind } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { inDemoMode } from '@/lib/demo-data.mjs';
import { usePolling } from '@/lib/usePolling';

const cycles = [
  { name: 'Water wash', icon: Droplets, price: 'standard_price', duration: 'standard_duration_min' },
  { name: 'Soap wash', icon: Droplets, price: 'premium_price', duration: 'premium_duration_min' },
  { name: 'Dry cycle', icon: Wind, price: 'dry_price', duration: 'dry_duration_min' },
] as const;

type Field = (typeof cycles)[number]['price' | 'duration'] | 'coin_timeout_seconds';
type Settings = Record<Field, string>;

const inputClass = 'mt-2 min-h-11 w-full rounded-lg border border-[var(--border)] bg-[var(--bg-input)] px-3 text-base tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]';

function toSettings(data: Record<Field, unknown>): Settings {
  return {
    standard_price: String(data.standard_price ?? ''),
    standard_duration_min: String(data.standard_duration_min ?? ''),
    premium_price: String(data.premium_price ?? ''),
    premium_duration_min: String(data.premium_duration_min ?? ''),
    dry_price: String(data.dry_price ?? ''),
    dry_duration_min: String(data.dry_duration_min ?? ''),
    coin_timeout_seconds: String(data.coin_timeout_seconds ?? ''),
  };
}

export default function ConfigurePage() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  const preserveDraft = useRef(false);

  async function refresh() {
    try {
      const data = await api.getVendoSettings();
      if (!preserveDraft.current) setSettings(toSettings(data));
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
    void api.getProfile().then(profile => setCanEdit(!inDemoMode() && ['admin', 'manager'].includes(profile.role))).catch(() => {});
  }, []);
  usePolling(refresh, { everyMs: 15000, jitterMs: 3000 });

  function change(field: Field, value: string) {
    preserveDraft.current = true;
    setDirty(true);
    setFeedback(null);
    setSettings(current => current && { ...current, [field]: value });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settings || !canEdit || !dirty || saving) return;
    setSaving(true);
    setFeedback(null);
    try {
      const values = Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, Number(value)])) as Record<Field, number>;
      await api.updateVendoSettings(values);
      setDirty(false);
      preserveDraft.current = false;
      setFeedback({ text: 'Wash and coin settings saved.' });
    } catch (error) {
      setFeedback({ text: error instanceof Error ? error.message : 'Could not save settings. Try again.', error: true });
    } finally {
      setSaving(false);
    }
  }

  return <>
    <Header title="Configure" subtitle="Wash cycles, the coin acceptor, and the NAEK timer" />
    <main className="mx-auto w-full max-w-6xl space-y-6 p-3 sm:p-5 lg:p-8">
      <nav aria-label="Configuration sections" className="flex flex-wrap gap-x-5 gap-y-1 border-b border-[var(--border)] pb-2 text-sm font-medium">
        <a href="#wash-settings" className="inline-flex min-h-11 items-center underline underline-offset-4">Wash and coins</a>
        <a href="#naek-settings" className="inline-flex min-h-11 items-center underline underline-offset-4">NAEK timer</a>
      </nav>
      <section id="wash-settings" aria-labelledby="wash-settings-heading" className="card scroll-mt-4 overflow-hidden">
        <header className="border-b border-[var(--border)] px-5 py-4 sm:px-6">
          <h2 id="wash-settings-heading" className="flex items-center gap-2 text-lg font-semibold"><Timer size={20} aria-hidden="true" /> Wash and coin settings</h2>
          <p className="mt-1 text-sm text-[var(--text-muted)]">Set the price and duration of each cycle and how long the coin acceptor waits for payment.</p>
        </header>
        {loadFailed && <p role="alert" className="px-5 pt-4 text-sm text-[var(--danger)]">Could not refresh settings. <button type="button" onClick={refresh} className="min-h-11 underline">Retry</button></p>}
        {!settings && !loadFailed && <p role="status" className="p-5">Loading settings…</p>}
        {settings && <form onSubmit={save}>
          <fieldset disabled={!canEdit || saving} className="min-w-0">
            <div className="grid divide-y divide-[var(--divider)] lg:grid-cols-3 lg:divide-x lg:divide-y-0">
              {cycles.map(({ name, icon: Icon, price, duration }) => <div key={name} className="p-5 sm:px-6">
                <h3 className="flex items-center gap-2 font-semibold"><Icon size={17} className="text-[var(--accent)]" aria-hidden="true" />{name}</h3>
                <div className="mt-4 grid grid-cols-2 gap-3">
                  <label className="min-w-0 text-sm">Price (₱)<input className={inputClass} type="number" min={1} step="0.01" required value={settings[price]} onChange={e => change(price, e.target.value)} /></label>
                  <label className="min-w-0 text-sm">Duration (min)<input className={inputClass} type="number" min={1} max={180} required value={settings[duration]} onChange={e => change(duration, e.target.value)} /></label>
                </div>
              </div>)}
            </div>
            <div className="border-t border-[var(--border)] p-5 sm:px-6">
              <h3 className="flex items-center gap-2 font-semibold"><Clock size={17} className="text-[var(--accent)]" aria-hidden="true" />Coin collection window</h3>
              <label className="mt-3 block max-w-52 text-sm">Timeout (seconds)<input className={inputClass} type="number" min={1} max={120} required value={settings.coin_timeout_seconds} onChange={e => change('coin_timeout_seconds', e.target.value)} /></label>
            </div>
          </fieldset>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] bg-[var(--bg-input)] px-5 py-4 sm:px-6">
            <p role={feedback?.error ? 'alert' : 'status'} className={`text-sm ${feedback?.error ? 'text-[var(--danger)]' : 'text-[var(--text-secondary)]'}`}>
              {feedback?.text ?? (!canEdit ? 'An administrator or manager can edit these settings.' : dirty ? 'Unsaved changes' : 'Current settings')}
            </p>
            {canEdit && <button disabled={!dirty || saving} className="btn btn-primary min-h-11 gap-2 px-4 disabled:opacity-50" type="submit"><Save size={16} aria-hidden="true" />{saving ? 'Saving…' : 'Save configuration'}</button>}
          </div>
        </form>}
      </section>

      <section id="naek-settings" aria-labelledby="naek-settings-heading" className="scroll-mt-4 space-y-4 border-t border-[var(--border)] pt-5">
        <h2 id="naek-settings-heading" className="text-lg font-semibold">NAEK timer</h2>
        <NaekLiveCard />
        <NaekConfigCard canEdit={canEdit} />
      </section>
    </main>
  </>;
}
