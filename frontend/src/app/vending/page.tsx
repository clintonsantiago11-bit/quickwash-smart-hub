'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Header from '@/components/Header';
import { api } from '@/lib/api';
import { inDemoMode } from '@/lib/demo-data.mjs';
import { SAMPLE_TRANSACTION_TYPES, subscribeToSamplePayments } from '@/lib/sample-payments.mjs';
import { exportRows } from '@/lib/export';
import { usePolling } from '@/lib/usePolling';

type Transaction = { id: string; amount: number; method: string; time: string; cycle?: string; newlyAdded?: boolean };
type Result = { data: Transaction[]; current_page: number; last_page: number; total: number; sample?: boolean };
const currency = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' });
const emptyFilters = { from: '', to: '', cycle: '' };
const subscribeToSampleMode = () => () => {};
const sampleModeOnServer = () => false;

export default function TransactionsPage() {
  const sampleMode = useSyncExternalStore(subscribeToSampleMode, inDemoMode, sampleModeOnServer);
  const refreshPage = useRef<(() => void) | null>(null);
  const [filters, setFilters] = useState(emptyFilters);
  const [query, setQuery] = useState({ ...emptyFilters, page: 1 });
  const [today, setToday] = useState<{ today_collected: number; today_transactions: number; available_credit?: number } | null>(null);
  const [result, setResult] = useState<{ query: typeof query; page: Result } | null>(null);
  const [failedQuery, setFailedQuery] = useState<typeof query | null>(null);
  const [exportFailed, setExportFailed] = useState(false);
  const page = result?.query === query ? result.page : null;
  const failed = failedQuery === query;

  useEffect(() => {
    void api.getVendingStats().then(setToday).catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({ page: String(query.page) });
    for (const key of ['from', 'to', 'cycle'] as const) {
      if (query[key]) params.set(key, query[key]);
    }
    let pending = false;
    const loadPage = async () => {
      if (pending) return;
      pending = true;
      try {
        const page: Result = await api.getTransactions(params);
        if (!cancelled) {
          setResult({ query, page });
          setFailedQuery(null);
        }
      } catch {
        if (!cancelled) setFailedQuery(query);
      } finally {
        pending = false;
      }
    };
    const unsubscribe = inDemoMode() ? subscribeToSamplePayments(() => {
      void loadPage();
      void api.getVendingStats().then(setToday).catch(() => {});
    }) : undefined;
    refreshPage.current = query.page === 1 ? loadPage : null;
    void loadPage();
    return () => { cancelled = true; refreshPage.current = null; unsubscribe?.(); };
  }, [query]);

  usePolling(() => {
    refreshPage.current?.();
    void api.getVendingStats().then(setToday).catch(() => {});
  }, { everyMs: 15000, jitterMs: 3000 });

  async function download() {
    if (!page?.data.length) return;
    setExportFailed(false);
    try {
      await exportRows(page.data.map(row => ({
        Transaction: row.id, Time: row.time, Method: row.method, 'Amount (PHP)': row.amount,
        ...(page.sample ? { Cycle: row.cycle ?? '', Source: 'Sample' } : {}),
      })), `${inDemoMode() ? "sample-" : ""}quickwash-transactions-page-${page.current_page}`, 'csv');
    } catch {
      setExportFailed(true);
    }
  }

  return <>
    <Header title="Transactions" subtitle="Review payments recorded by the coin acceptor" />
    <main className="mx-auto w-full max-w-[1600px] space-y-4 p-4 md:p-6">
      <dl className={`card grid grid-cols-2 gap-4 p-4 ${sampleMode ? 'sm:grid-cols-3' : ''}`}>
        <div><dt className="text-sm text-[var(--text-muted)]">Collected today</dt><dd className="text-xl font-semibold">{today ? currency.format(today.today_collected) : 'Unavailable'}</dd></div>
        <div><dt className="text-sm text-[var(--text-muted)]">Transactions today</dt><dd className="text-xl font-semibold">{today?.today_transactions ?? 'Unavailable'}</dd></div>
        {sampleMode && <div><dt className="text-sm text-[var(--text-muted)]">Available credit</dt><dd className="text-xl font-semibold">{typeof today?.available_credit === 'number' ? currency.format(today.available_credit) : 'Unavailable'}</dd></div>}
      </dl>
      <form className="card flex flex-wrap items-end gap-4 p-4" onSubmit={event => {
        event.preventDefault();
        setQuery({ ...filters, page: 1 });
      }}>
        <label className="grid gap-1 text-sm">From
          <input type="date" value={filters.from} max={filters.to || undefined} onChange={event => setFilters({ ...filters, from: event.target.value })} className="min-h-11 rounded-lg border border-[var(--border)] bg-[var(--bg-input)] px-3" />
        </label>
        <label className="grid gap-1 text-sm">Through
          <input type="date" value={filters.to} min={filters.from || undefined} onChange={event => setFilters({ ...filters, to: event.target.value })} className="min-h-11 rounded-lg border border-[var(--border)] bg-[var(--bg-input)] px-3" />
        </label>
        {sampleMode && <div className="grid gap-1 text-sm">
          <label htmlFor="transaction-cycle">Cycle or credit</label>
          <select
            id="transaction-cycle"
            value={filters.cycle}
            onChange={event => setFilters({ ...filters, cycle: event.target.value })}
            className="min-h-11 rounded-lg border border-[var(--border)] bg-[var(--bg-input)] px-3"
          >
            <option value="">All types</option>
            {SAMPLE_TRANSACTION_TYPES.map(type => <option key={type} value={type}>{type}</option>)}
          </select>
        </div>}
        <button type="submit" className="btn btn-primary min-h-11 px-4">Apply filters</button>
        <button type="button" onClick={() => { setFilters(emptyFilters); setQuery({ ...emptyFilters, page: 1 }); }} className="btn btn-ghost min-h-11 px-4">Clear</button>
      </form>
      <section className="card space-y-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-semibold">{page ? `${page.total} ${page.sample ? 'sample ' : ''}payments` : 'Payment history'}</h2>
          <button disabled={failed || !page?.data.length} onClick={download} className="btn btn-ghost min-h-11 px-4 disabled:opacity-50">Export this page</button>
        </div>
        {exportFailed && <p role="alert">Could not export this page. Try again.</p>}
        {failed && <p role="alert">Could not refresh payments. {page && 'Showing last loaded results.'} <button className="btn btn-ghost min-h-11 px-4 underline" onClick={() => setQuery({ ...query })}>Retry</button></p>}
        {!page && !failed && <p role="status">Loading payments…</p>}
        {page?.data.length === 0 && <p>No payments match these filters.</p>}
        {!!page?.data.length && <ul className="divide-y divide-[var(--border)]">
          {page.data.map(row => <li key={row.id} className={`grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 py-3 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-center ${row.newlyAdded ? 'motion-safe:animate-[fadeIn_0.5s_ease-out_forwards]' : ''}`}>
            <span className="font-medium">{row.id}</span>
            <span className="text-right font-semibold tabular-nums sm:order-last">{currency.format(row.amount)}</span>
            <span className="text-sm text-[var(--text-muted)]">{row.cycle ? `${row.method} · ${row.cycle}` : row.method}</span>
            <span className="text-right text-sm text-[var(--text-muted)] sm:text-left">{row.time}</span>
          </li>)}
        </ul>}
        {page && page.last_page > 1 && <nav aria-label="Payment pages" className="flex flex-wrap items-center justify-between gap-2">
          <button disabled={page.current_page <= 1} onClick={() => setQuery({ ...query, page: page.current_page - 1 })} className="btn btn-ghost min-h-11 px-4 disabled:opacity-50">Previous</button>
          <span>Page {page.current_page} of {page.last_page}</span>
          <button disabled={page.current_page >= page.last_page} onClick={() => setQuery({ ...query, page: page.current_page + 1 })} className="btn btn-ghost min-h-11 px-4 disabled:opacity-50">Next</button>
        </nav>}
      </section>
    </main>
  </>;
}
